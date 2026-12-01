import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGoogleShare, isGoogleCookie, loadGoogleShare, saveGoogleShare, setDetails, type Cookie, type CookieStore } from '../src/main/googleshare'

/** In-memory cookie store that fires 'changed' like electron's (set = overwrite + add). */
function store() {
  const jar = new Map<string, Cookie>()
  const fns: ((e: unknown, c: Cookie, cause: string, removed: boolean) => void)[] = []
  const key = (d: string, p: string, n: string) => `${d}|${p}|${n}`
  const fire = (c: Cookie, cause: string, removed: boolean) => fns.forEach((f) => f({}, c, cause, removed))
  const s: CookieStore & { jar: Map<string, Cookie>; page(c: Cookie): void; signOut(c: Cookie): void } = {
    jar,
    get: async ({ domain }) => [...jar.values()].filter((c) => !domain || isGoogleCookie(c.domain)),
    set: async (d) => {
      const domain = (d.domain as string) ?? new URL(d.url as string).hostname
      const c: Cookie = { name: d.name as string, value: d.value as string, domain, path: d.path as string, hostOnly: !d.domain, expirationDate: d.expirationDate as number }
      const k = key(domain, c.path ?? '/', c.name)
      const old = jar.get(k)
      if (old) fire(old, 'overwrite', true)
      jar.set(k, c)
      fire(c, 'explicit', false)
    },
    remove: async (url, name) => {
      for (const [k, c] of jar) if (c.name === name && url.includes((c.domain ?? '').replace(/^\./, ''))) {
        jar.delete(k)
        fire(c, 'explicit', true)
      }
    },
    on: (_e, fn) => fns.push(fn),
    page: (c) => void s.set({ url: 'https://x', ...c, domain: c.domain }),
    signOut: (c) => {
      jar.delete(key(c.domain!, c.path ?? '/', c.name))
      fire(c, 'expired_overwrite', true)
    }
  }
  return s
}
const tick = () => new Promise((r) => setTimeout(r, 0))
const SID: Cookie = { name: 'SID', value: 'v1', domain: '.google.com', path: '/', expirationDate: 2e9 }

describe('isGoogleCookie', () => {
  it('google.com and subdomains only', () => {
    for (const d of ['.google.com', 'google.com', 'accounts.google.com']) expect(isGoogleCookie(d), d).toBe(true)
    for (const d of ['.reddit.com', 'google.com.evil.io', 'notgoogle.com', undefined]) expect(isGoogleCookie(d), String(d)).toBe(false)
  })
  it('host-only cookies are set without a domain', () => {
    expect(setDetails({ name: '__Host-X', value: 'a', domain: 'accounts.google.com', hostOnly: true, path: '/' }).domain).toBeUndefined()
    expect(setDetails(SID).domain).toBe('.google.com')
  })
})

describe('shared Google sign-in', () => {
  it('a Google login in one account reaches the others and new ones, other cookies do not', async () => {
    const shared = store(), a = store(), b = store()
    const g = createGoogleShare(shared, () => true)
    await g.add(a)
    await g.add(b)
    a.page(SID)
    a.page({ name: 'reddit_session', value: 'r', domain: '.reddit.com', path: '/' })
    await tick()
    expect([...b.jar.values()].map((c) => c.name)).toEqual(['SID'])
    expect([...shared.jar.values()].map((c) => c.value)).toEqual(['v1'])
    const c = store()
    await g.add(c)
    expect([...c.jar.values()].map((x) => x.value)).toEqual(['v1'])
  })
  it('an account signed in before the feature fills the shared store', async () => {
    const shared = store(), a = store(), b = store()
    a.jar.set('x', SID)
    const g = createGoogleShare(shared, () => true)
    await g.add(a)
    await g.add(b)
    expect([...b.jar.values()].map((x) => x.value)).toEqual(['v1'])
  })
  it('signing out of Google in a page signs out everywhere; an account logout does not', async () => {
    const shared = store(), a = store(), b = store()
    const g = createGoogleShare(shared, () => true)
    await g.add(a)
    await g.add(b)
    a.page(SID)
    await tick()
    await a.remove('https://google.com/', 'SID') // GuiseDesk "Log out" of account a
    await tick()
    expect(b.jar.size).toBe(1)
    b.signOut([...b.jar.values()][0])
    await tick()
    expect(shared.jar.size).toBe(0)
  })
  it('does nothing while off', async () => {
    const shared = store(), a = store(), b = store()
    const g = createGoogleShare(shared, () => false)
    await g.add(a)
    await g.add(b)
    a.page(SID)
    await tick()
    expect(b.jar.size + shared.jar.size).toBe(0)
  })
})

describe('setting', () => {
  it('on by default, saved without touching other keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gs-'))
    expect(loadGoogleShare(dir)).toBe(true)
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ blocking: { ads: true, popups: true } }))
    saveGoogleShare(dir, false)
    expect(loadGoogleShare(dir)).toBe(false)
    saveGoogleShare(dir, true)
    expect(loadGoogleShare(dir)).toBe(true)
  })
})
