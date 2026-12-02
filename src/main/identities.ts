// Sign-in identities (D64-D76): a provider login (Google, later Microsoft/Apple) kept in its own private store, which
// GuiseDesk accounts can link to. Only linked accounts get that login; Google rotates its cookies, so each identity's
// group (its store + the sessions of its linked accounts) is mirrored two-way, never across groups.
// Plain TS, no electron import: sessions come in as CookieStore, deletion and ids as injected functions.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Account } from './accounts'
import { writeAtomic } from './atomic'
import { isPartitionHost, onPartition, partitionHost, partitionOf } from './sharing'
import { isGoogleCookie, isProviderCookie, PROVIDERS, providerOf } from './providers'
import { checkLink, NO_LINK } from './validate'

export { isGoogleCookie, isProviderCookie, PROVIDERS, providerOf }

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
  flushStore?(): Promise<void>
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

export interface Identity {
  id: string
  provider: string
  label: string
  state: 'signed-in' | 'signed-out'
  createdAt: number
  /** Made from PR #3's shared store (D74); its presence means the migration already ran. */
  legacy?: true
}

const file = (dir: string) => join(dir, 'identities.json')

export function loadIdentities(dir: string): Identity[] {
  try {
    const data = JSON.parse(readFileSync(file(dir), 'utf8'))
    return Array.isArray(data) ? data.filter((i) => i && typeof i.id === 'string' && providerOf(i.provider)) : []
  } catch {
    return []
  }
}

export function saveIdentities(dir: string, list: Identity[]): void {
  writeAtomic(file(dir), JSON.stringify(list, null, 2), undefined, 0o600)
}

/** Partition of an identity's private store. */
export const identityPartition = (id: string): string => `persist:idp-${id}`

/** The host of a partition: the first account on it, resolved to its partition host. */
function hostOnPartition<T extends Pick<Account, 'id' | 'shareWith'>>(accounts: T[], partition: string): T | undefined {
  const m = accounts.find((a) => partitionOf(a) === partition)
  return m ? partitionHost(m, accounts) : undefined
}

/** The identity an account uses for a provider: a sharer (D36) reads it from its host. */
export function linkedIdentity(accounts: Pick<Account, 'id' | 'shareWith' | 'signIn'>[], accountId: string, provider: string): string | undefined {
  const a = accounts.find((x) => x.id === accountId)
  if (!a) return undefined
  const host = partitionHost(a, accounts)
  return (host?.signIn as Record<string, string | undefined> | undefined)?.[provider]
}

export type IdentityEvent = { type: 'signed-out'; identityId: string } | { type: 'login'; identityId: string } | { type: 'changed' }

/** D75: a label GuiseDesk made itself ("Google 2"); only these are replaced by the detected email, never a user's own name. */
export function isAutoLabel(label: string, provider: string): boolean {
  const p = providerOf(provider)
  return !!p && new RegExp(`^${p.name} \\d+$`).test(label)
}

/** First signed-in email in Google's ListAccounts reply (best effort), lower-cased. */
export function parseListAccounts(text: string): string | undefined {
  const m = /"gaia\.l\.a",\d+,"[^"]*","([^"@\s]+@[^"@\s]+)"/.exec(text)
  return m ? m[1].toLowerCase() : undefined
}

export interface IdentityDeps {
  dir: string
  /** Cookie store of a session partition name (`persist:...`). */
  cookies: (partition: string) => CookieStore
  accounts: () => Account[]
  /** Persist an account's link (host accounts only; already validated). */
  saveLink: (accountId: string, provider: string, identityId: string | null) => void
  /** Clear a partition's data and delete its folder under Partitions/. */
  destroy: (partition: string) => Promise<void>
  /** Whether a partition's folder exists (so migration never creates the old store). Default: yes. */
  exists?: (partition: string) => boolean
  emit?: (e: IdentityEvent) => void
  log?: (line: string) => void
  newId?: () => string
  now?: () => number
}

/** PR #3's single shared store. */
export const LEGACY_PARTITION = 'persist:google-signin'

export function createIdentities(deps: IdentityDeps) {
  const { dir } = deps
  const log = deps.log ?? (() => {})
  const emit = deps.emit ?? (() => {})
  const newId = deps.newId ?? (() => randomBytes(6).toString('hex'))
  const now = deps.now ?? (() => Date.now())
  let list = loadIdentities(dir)
  // Last mirrored state per identity and cookie ('' = removed): an echo of our own copy is skipped, so stores never ping-pong.
  const echo = new Map<string, Map<string, string>>()
  const hooked = new Set<string>()
  const quiet = (p: Promise<unknown>) => p.catch((err) => log(`sign-in sync: ${String((err as Error)?.message ?? err)}`))
  const persist = () => saveIdentities(dir, list)
  const find = (id: string) => list.find((i) => i.id === id)
  const stateOf = (id: string) => {
    let m = echo.get(id)
    if (!m) echo.set(id, (m = new Map()))
    return m
  }

  /** Cookie stores of an identity's group: its own store plus the (deduped) sessions of linked accounts. */
  function members(i: Identity): CookieStore[] {
    const parts = new Set<string>([identityPartition(i.id)])
    const all = deps.accounts()
    for (const a of all) if (isPartitionHost(a, all) && (a.signIn as Record<string, string | undefined> | undefined)?.[i.provider] === i.id) parts.add(partitionOf(a))
    return [...parts].map((p) => deps.cookies(p))
  }

  async function clearProvider(store: CookieStore, provider: string): Promise<void> {
    const have = await store.get({ domain: providerOf(provider)!.cookieDomain })
    for (const c of have.filter((c) => isProviderCookie(provider, c.domain))) await quiet(store.remove(urlOf(c), c.name))
  }

  async function copyAll(from: CookieStore, to: CookieStore, i: Identity): Promise<void> {
    const have = await from.get({ domain: providerOf(i.provider)!.cookieDomain })
    for (const c of have.filter((c) => isProviderCookie(i.provider, c.domain))) {
      stateOf(i.id).set(keyOf(c), sigOf(c))
      await quiet(to.set(setDetails(c)))
    }
  }

  async function signOut(i: Identity): Promise<void> {
    i.state = 'signed-out'
    persist()
    echo.delete(i.id)
    for (const m of members(i)) await clearProvider(m, i.provider)
    emit({ type: 'signed-out', identityId: i.id })
    emit({ type: 'changed' })
  }

  /** Sign out only if, on the next tick, no login cookie is left on the provider's domain in the member the expiry came from. */
  async function confirmSignOut(i: Identity, from: CookieStore): Promise<void> {
    await new Promise((r) => setTimeout(r, 0))
    const p = providerOf(i.provider)!
    const left = (await from.get({ domain: p.cookieDomain })).some((c) => isProviderCookie(i.provider, c.domain) && p.loginCookie.test(c.name))
    if (!left && i.state === 'signed-in' && find(i.id)) await signOut(i)
  }

  function changed(i: Identity, from: CookieStore, c: Cookie, cause: string, removed: boolean): void {
    if (!isProviderCookie(i.provider, c.domain)) return
    const login = providerOf(i.provider)!.loginCookie.test(c.name)
    if (removed && cause === 'expired_overwrite' && login) {
      // A page may expire a duplicate/host-only copy while the real login stays: look again on the next tick.
      if (i.state === 'signed-in') void quiet(confirmSignOut(i, from))
      return
    }
    if (i.state === 'signed-out') {
      if (removed || !login) return // leftovers of the sign-out
      i.state = 'signed-in' // signed in again: the member that got the login seeds all the others and the store
      persist()
      emit({ type: 'changed' })
      for (const m of [...members(i), deps.cookies(identityPartition(i.id))]) if (m !== from) void quiet(copyAll(from, m, i))
    }
    if (!removed && login && i.state === 'signed-in' && isAutoLabel(i.label, i.provider)) emit({ type: 'login', identityId: i.id })
    // Only a page signing out (it overwrites with an expired cookie) passes a removal on. A replaced value arrives
    // as its own event; logging out or removing one GuiseDesk account (explicit) keeps the login for the others.
    if (removed && cause !== 'expired_overwrite') return
    const key = keyOf(c)
    const sig = removed ? '' : sigOf(c)
    const st = stateOf(i.id)
    if (st.get(key) === sig) return
    st.set(key, sig)
    for (const m of members(i)) if (m !== from) void quiet(removed ? m.remove(urlOf(c), c.name) : m.set(setDetails(c)))
  }

  function hookStore(i: Identity): void {
    const p = identityPartition(i.id)
    if (hooked.has(p)) return
    hooked.add(p)
    const store = deps.cookies(p)
    store.on('changed', (_e, c, cause, removed) => {
      const cur = find(i.id)
      if (cur) changed(cur, store, c, cause, removed)
    })
  }

  const providerIds = () => Object.values(PROVIDERS).filter((p) => p.enabled).map((p) => p.id)
  const lowestLabel = (provider: string, skip?: string) => {
    const taken = new Set(list.filter((i) => i.provider === provider && i.id !== skip).map((i) => i.label))
    let n = 1
    while (taken.has(`${providerOf(provider)!.name} ${n}`)) n++
    return `${providerOf(provider)!.name} ${n}`
  }

  const api = {
    list: (): Identity[] => list.map((i) => ({ ...i })),

    /** D75: the signed-in email read from the provider; replaces the label only while it is an auto label. */
    detected(id: string, email: string): boolean {
      const i = find(id)
      const t = String(email ?? '').trim().slice(0, 80)
      if (!i || !t || !isAutoLabel(i.label, i.provider)) return false
      i.label = t
      persist()
      emit({ type: 'changed' })
      return true
    },

    /** Hook the stores of every saved identity (call once at start, after migrate). */
    start(): void {
      for (const i of list) hookStore(i)
    },

    async create(provider: string): Promise<{ id: string; partition: string }> {
      const p = providerOf(String(provider))
      if (!p || !p.enabled) throw new Error('Unknown sign-in provider')
      const i: Identity = { id: newId(), provider: p.id, label: lowestLabel(p.id), state: 'signed-in', createdAt: now() }
      list = [...list, i]
      persist()
      hookStore(i)
      emit({ type: 'changed' })
      return { id: i.id, partition: identityPartition(i.id) }
    },

    setLabel(id: string, label: string): void {
      const i = find(id)
      if (!i) throw new Error('Unknown sign-in account')
      const t = String(label ?? '').trim().slice(0, 80)
      i.label = t || lowestLabel(i.provider, i.id)
      persist()
      emit({ type: 'changed' })
    },

    /** Link, switch (identityId) or unlink (null) an account. Unlinking/switching removes the old login's cookies from its session only. */
    async linkAccount(accountId: string, provider: string, identityId: string | null): Promise<void> {
      const err = checkLink(deps.accounts(), list, accountId, provider, identityId)
      if (err) throw new Error(err)
      const a = deps.accounts().find((x) => x.id === accountId)!
      const current = (a.signIn as Record<string, string | undefined> | undefined)?.[provider] ?? null
      if (current === identityId) return
      const ses = deps.cookies(partitionOf(a))
      const i = identityId && identityId !== NO_LINK ? find(identityId) : undefined
      // Whatever login the session holds (an old link's, a 'none' account's own, or a signed-out account's) goes before
      // it joins a group, so it can never reach the store or the other members.
      if ((current && current !== NO_LINK) || i) await clearProvider(ses, provider)
      deps.saveLink(accountId, provider, identityId)
      if (i && i.state === 'signed-in') await copyAll(deps.cookies(identityPartition(i.id)), ses, i) // the account takes the identity's login, not a mix
      emit({ type: 'changed' })
    },

    /** An account session was created: it passes its provider changes on to its identity's group and gets the login now. */
    attach(partition: string): void {
      if (!hooked.has(partition)) {
        hooked.add(partition)
        const ses = deps.cookies(partition)
        ses.on('changed', (_e, c, cause, removed) => {
          const accounts = deps.accounts()
          for (const id of providerIds()) {
            if (!isProviderCookie(id, c.domain)) continue
            const host = hostOnPartition(accounts, partition)
            const link = (host?.signIn as Record<string, string | undefined> | undefined)?.[id]
            const i = link ? find(link) : undefined
            if (i && i.provider === id) changed(i, ses, c, cause, removed)
          }
        })
      }
      const accounts = deps.accounts()
      const host = hostOnPartition(accounts, partition)
      if (!host) return
      for (const id of providerIds()) {
        const i = find((host.signIn as Record<string, string | undefined> | undefined)?.[id] ?? '')
        if (i && i.state === 'signed-in') void quiet(copyAll(deps.cookies(identityPartition(i.id)), deps.cookies(partition), i))
      }
    },

    /** Unlinks every linked account (their cookies go, D72), clears and deletes the store, drops the identity (D76). */
    async remove(id: string): Promise<void> {
      const i = find(id)
      if (!i) throw new Error('Unknown sign-in account')
      for (const a of deps.accounts().filter((x) => (x.signIn as Record<string, string | undefined> | undefined)?.[i.provider] === id)) await api.linkAccount(a.id, i.provider, null)
      await clearProvider(deps.cookies(identityPartition(id)), i.provider)
      await deps.destroy(identityPartition(id))
      list = list.filter((x) => x.id !== id)
      echo.delete(id)
      persist()
      emit({ type: 'changed' })
    },

    /** D74: PR #3's shared store becomes identity "Google 1" (linked to nothing) if it holds a login; then it is deleted. */
    async migrate(): Promise<void> {
      dropLegacySetting(dir)
      if (deps.exists && !deps.exists(LEGACY_PARTITION)) return
      const old = deps.cookies(LEGACY_PARTITION)
      let have: Cookie[]
      try {
        have = (await old.get({ domain: 'google.com' })).filter((c) => isGoogleCookie(c.domain))
      } catch (err) {
        log(`migration: could not read the old Google store, keeping it: ${String((err as Error)?.message ?? err)}`)
        throw err
      }
      const logins = have.filter((c) => PROVIDERS.google.loginCookie.test(c.name))
      // A crash or failed delete after the identity was saved must not make a second one on the next start.
      if (logins.length && !list.some((i) => i.legacy)) {
        // Copy into a fresh store first; the identity exists only once the copy is verified, the old store goes last.
        const id = newId()
        const partition = identityPartition(id)
        const store = deps.cookies(partition)
        try {
          for (const c of have) await store.set(setDetails(c))
          await store.flushStore?.()
          const now2 = await store.get({ domain: 'google.com' })
          const missing = logins.filter((c) => !now2.some((n) => n.name === c.name && (n.domain ?? '').replace(/^\./, '') === (c.domain ?? '').replace(/^\./, '')))
          if (missing.length) throw new Error(`copy not verified (missing ${missing.map((c) => c.name).join(', ')})`)
        } catch (err) {
          log(`migration failed, keeping the old Google store: ${String((err as Error)?.message ?? err)}`)
          await deps.destroy(partition).catch(() => {})
          throw err
        }
        const i: Identity = { id, provider: 'google', label: lowestLabel('google'), state: 'signed-in', createdAt: now(), legacy: true }
        list = [...list, i]
        persist()
        hookStore(i)
        emit({ type: 'changed' })
        log('migrated the shared Google sign-in to an identity')
      }
      await deps.destroy(LEGACY_PARTITION)
    }
  }
  return api
}

/** Drops settings.json `shareGoogleSignIn` (PR #3's switch); other keys stay. */
export function dropLegacySetting(dir: string): void {
  const f = join(dir, 'settings.json')
  let all: Record<string, unknown>
  try {
    all = JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return
  }
  if (!all || typeof all !== 'object' || !('shareGoogleSignIn' in all)) return
  delete all.shareGoogleSignIn
  writeAtomic(f, JSON.stringify(all, null, 2), undefined, 0o600)
}
