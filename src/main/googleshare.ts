// Shared Google sign-in (D47): Google's login cookies are mirrored between every account session and one shared
// store, so signing in to Google once covers every account ("Continue with Google" only asks which Google account).
// The service's own login stays per account. Plain TS, no electron import: sessions come in as CookieStore.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from './atomic'

export interface Cookie {
  name: string
  value: string
  domain?: string
  hostOnly?: boolean
  path?: string
  secure?: boolean
  httpOnly?: boolean
  session?: boolean
  expirationDate?: number
  sameSite?: string
}

/** The part of electron's Cookies API this uses. */
export interface CookieStore {
  get(filter: { domain?: string }): Promise<Cookie[]>
  set(details: Record<string, unknown>): Promise<void>
  remove(url: string, name: string): Promise<void>
  on(event: 'changed', fn: (e: unknown, cookie: Cookie, cause: string, removed: boolean) => void): unknown
}

/** google.com and its subdomains (accounts.google.com); never look-alikes such as google.com.evil.io. */
export function isGoogleCookie(domain: string | undefined): boolean {
  const d = (domain ?? '').replace(/^\./, '').toLowerCase()
  return d === 'google.com' || d.endsWith('.google.com')
}

const keyOf = (c: Cookie) => `${(c.domain ?? '').toLowerCase()}|${c.path ?? '/'}|${c.name}`
const sigOf = (c: Cookie) => `${c.value}|${c.expirationDate ?? ''}`
const urlOf = (c: Cookie) => `https://${(c.domain ?? '').replace(/^\./, '')}${c.path ?? '/'}`

/** cookies.set details that recreate the cookie (host-only cookies get no domain, as Chromium wants). */
export function setDetails(c: Cookie): Record<string, unknown> {
  const d: Record<string, unknown> = { url: urlOf(c), name: c.name, value: c.value, path: c.path ?? '/', secure: c.secure ?? true, httpOnly: !!c.httpOnly }
  if (!c.hostOnly && c.domain) d.domain = c.domain
  if (!c.session && c.expirationDate) d.expirationDate = c.expirationDate
  if (c.sameSite && c.sameSite !== 'unspecified') d.sameSite = c.sameSite
  return d
}

export function createGoogleShare(shared: CookieStore, on: () => boolean, log: (line: string) => void = () => {}) {
  const members = new Set<CookieStore>([shared])
  // Last mirrored state per cookie ('' = removed): an echo of our own copy is skipped, so stores never ping-pong.
  const state = new Map<string, string>()
  const quiet = (p: Promise<unknown>) => p.catch((err) => log(`google share: ${String((err as Error)?.message ?? err)}`))

  const copy = (c: Cookie, to: CookieStore) => quiet(to.set(setDetails(c)))
  const changed = (from: CookieStore, c: Cookie, cause: string, removed: boolean) => {
    if (!on() || !isGoogleCookie(c.domain)) return
    // Only a page signing out of Google (it overwrites with an expired cookie) passes a removal on. A replaced value
    // arrives as its own event; logging out or removing one GuiseDesk account (explicit) keeps Google for the others.
    if (removed && cause !== 'expired_overwrite') return
    const key = keyOf(c)
    const sig = removed ? '' : sigOf(c)
    if (state.get(key) === sig) return
    state.set(key, sig)
    for (const m of members) if (m !== from) void (removed ? quiet(m.remove(urlOf(c), c.name)) : copy(c, m))
  }
  shared.on('changed', (_e, c, cause, removed) => changed(shared, c, cause, removed))

  return {
    /** An account session: gets the shared Google login now and passes its own changes on. Once per session. */
    async add(ses: CookieStore): Promise<void> {
      if (members.has(ses)) return
      members.add(ses)
      ses.on('changed', (_e, c, cause, removed) => changed(ses, c, cause, removed))
      if (!on()) return
      const [have, own] = await Promise.all([shared.get({ domain: 'google.com' }), ses.get({ domain: 'google.com' })])
      const sharedKeys = new Set(have.map(keyOf))
      // Fill the shared store from an account that signed in before this feature, then give the account the shared login.
      for (const c of own.filter((c) => isGoogleCookie(c.domain) && !sharedKeys.has(keyOf(c)))) {
        state.set(keyOf(c), sigOf(c))
        await copy(c, shared)
      }
      for (const c of have.filter((c) => isGoogleCookie(c.domain))) {
        state.set(keyOf(c), sigOf(c))
        await copy(c, ses)
      }
    },
    count: () => members.size - 1
  }
}

function readAll(dir: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
  } catch {
    return {}
  }
}

/** settings.json `shareGoogleSignIn`: on unless explicitly false. */
export const loadGoogleShare = (dir: string): boolean => readAll(dir).shareGoogleSignIn !== false

export function saveGoogleShare(dir: string, on: boolean): void {
  writeAtomic(join(dir, 'settings.json'), JSON.stringify({ ...readAll(dir), shareGoogleSignIn: on === true }, null, 2))
}
