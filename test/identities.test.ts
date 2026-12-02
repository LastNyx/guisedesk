import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createIdentities, isGoogleCookie, isProviderCookie, loadIdentities, PROVIDERS, setDetails, linkedIdentity, type Cookie, type CookieStore } from '../src/main/identities'
import type { Account } from '../src/main/accounts'

/** In-memory cookie store that fires 'changed' like electron's (set = overwrite + add). */
function store() {
  const jar = new Map<string, Cookie>()
  const fns: ((e: unknown, c: Cookie, cause: string, removed: boolean) => void)[] = []
  const key = (d: string, p: string, n: string) => `${d}|${p}|${n}`
  const fire = (c: Cookie, cause: string, removed: boolean) => fns.forEach((f) => f({}, c, cause, removed))
  const s: CookieStore & { jar: Map<string, Cookie>; page(c: Cookie): void; signOut(c: Cookie): void; names(): string[] } = {
    jar,
    get: async ({ domain }) => [...jar.values()].filter((c) => !domain || (c.domain ?? '').replace(/^\./, '').endsWith(domain)),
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
      for (const [k, c] of [...jar]) if (c.name === name && url.includes((c.domain ?? '').replace(/^\./, ''))) {
        jar.delete(k)
        fire(c, 'explicit', true)
      }
    },
    on: (_e, fn) => fns.push(fn),
    page: (c) => void s.set({ url: 'https://x', ...c, domain: c.domain }),
    signOut: (c) => {
      jar.delete(key(c.domain!, c.path ?? '/', c.name))
      fire(c, 'expired_overwrite', true)
    },
    names: () => [...jar.values()].map((c) => c.name).sort()
  }
  return s
}
type FakeStore = ReturnType<typeof store>
const tick = () => new Promise((r) => setTimeout(r, 0))
const SID: Cookie = { name: 'SID', value: 'v1', domain: '.google.com', path: '/', expirationDate: 2e9 }
const REDDIT: Cookie = { name: 'reddit_session', value: 'r', domain: '.reddit.com', path: '/' }
const acc = (id: string, extra: Partial<Account> = {}): Account => ({ id, serviceId: 'gmail', label: id, colour: '#112233', order: 0, ...extra })

function setup(accounts: Account[], opts: { newId?: () => string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'idn-'))
  const stores = new Map<string, FakeStore>()
  const cookies = (p: string) => {
    let s = stores.get(p)
    if (!s) stores.set(p, (s = store()))
    return s
  }
  const destroyed: string[] = []
  const hooks: { failDestroy?: (partition: string) => boolean } = {}
  const events: { type: string; identityId?: string }[] = []
  let n = 0
  const eng = createIdentities({
    dir,
    cookies,
    accounts: () => accounts,
    saveLink: (id, provider, identityId) => {
      const a = accounts.find((x) => x.id === id)!
      const { [provider as 'google']: _old, ...rest } = a.signIn ?? {}
      const next = identityId ? { ...rest, [provider]: identityId } : rest
      if (Object.keys(next).length) a.signIn = next
      else delete a.signIn
    },
    destroy: async (partition) => {
      if (hooks.failDestroy?.(partition)) throw new Error('rm failed')
      destroyed.push(partition)
      stores.get(partition)?.jar.clear()
    },
    emit: (e) => events.push(e),
    newId: opts.newId ?? (() => `id${++n}`),
    now: () => 1000
  })
  return { dir, stores, cookies, eng, destroyed, events, accounts, hooks }
}
/** Partition of an account in these tests (no sharers unless shareWith). */
const part = (a: { id: string; shareWith?: string }) => `persist:${a.shareWith ?? a.id}`

describe('cookie helpers', () => {
  it('google.com and subdomains only', () => {
    for (const d of ['.google.com', 'google.com', 'accounts.google.com']) expect(isGoogleCookie(d), d).toBe(true)
    for (const d of ['.reddit.com', 'google.com.evil.io', 'notgoogle.com', undefined]) expect(isGoogleCookie(d), String(d)).toBe(false)
    expect(isProviderCookie('google', 'accounts.google.com')).toBe(true)
  })
  it('host-only cookies are set without a domain', () => {
    expect(setDetails({ name: '__Host-X', value: 'a', domain: 'accounts.google.com', hostOnly: true, path: '/' }).domain).toBeUndefined()
    expect(setDetails(SID).domain).toBe('.google.com')
  })
  it('registry: google enabled, facebook never a provider', () => {
    expect(PROVIDERS.google.enabled).toBe(true)
    expect(PROVIDERS.google.signInHosts).toContain('accounts.google.com')
    expect(Object.keys(PROVIDERS)).not.toContain('facebook')
    expect(Object.keys(PROVIDERS)).not.toContain('meta')
  })
})

describe('identities.json', () => {
  it('is written 0600 with the identity shape', async () => {
    const t = setup([])
    const made = await t.eng.create('google')
    expect(made).toEqual({ id: 'id1', partition: 'persist:idp-id1' })
    const f = join(t.dir, 'identities.json')
    expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual([{ id: 'id1', provider: 'google', label: 'Google 1', state: 'signed-in', createdAt: 1000 }])
    expect(loadIdentities(t.dir)).toHaveLength(1)
  })
  it('label falls back to the lowest free "Google N"; rename works', async () => {
    const t = setup([])
    const a = await t.eng.create('google')
    const b = await t.eng.create('google')
    const c = await t.eng.create('google')
    expect(t.eng.list().map((i) => i.label)).toEqual(['Google 1', 'Google 2', 'Google 3'])
    await t.eng.remove(b.id)
    const d = await t.eng.create('google')
    expect(t.eng.list().find((i) => i.id === d.id)!.label).toBe('Google 2')
    t.eng.setLabel(a.id, '  me@x.com ')
    expect(t.eng.list().find((i) => i.id === a.id)!.label).toBe('me@x.com')
    expect(() => t.eng.setLabel('nope', 'x')).toThrow()
    expect(c.id).toBeTruthy()
  })
  it('refuses an unknown or disabled provider', async () => {
    const t = setup([])
    await expect(t.eng.create('microsoft')).rejects.toThrow()
    await expect(t.eng.create('facebook')).rejects.toThrow()
  })
})

describe('account links', () => {
  it('a sharer reads its link from the host; setting it on a sharer is refused', async () => {
    const host = acc('h'), sharer = acc('s', { shareWith: 'h' })
    const t = setup([host, sharer])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('h', 'google', i.id)
    expect(host.signIn).toEqual({ google: i.id })
    expect(linkedIdentity(t.accounts, 's', 'google')).toBe(i.id)
    await expect(t.eng.linkAccount('s', 'google', i.id)).rejects.toThrow()
    expect(sharer.signIn).toBeUndefined()
  })
  it('refuses unknown account or identity', async () => {
    const t = setup([acc('a')])
    await expect(t.eng.linkAccount('a', 'google', 'zzz')).rejects.toThrow()
    await expect(t.eng.linkAccount('nope', 'google', null)).rejects.toThrow()
  })
})

describe('group sync', () => {
  it('a change in a linked account reaches the store and other linked members, never unlinked accounts or other groups', async () => {
    const a = acc('a'), b = acc('b'), c = acc('c'), d = acc('d')
    const t = setup([a, b, c, d])
    const i1 = await t.eng.create('google')
    const i2 = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i1.id)
    await t.eng.linkAccount('b', 'google', i1.id)
    await t.eng.linkAccount('d', 'google', i2.id)
    for (const x of [a, b, c, d]) t.eng.attach(part(x))
    t.cookies(part(a)).page(SID)
    t.cookies(part(a)).page(REDDIT)
    await tick()
    expect(t.cookies(part(b)).names()).toEqual(['SID'])
    expect(t.cookies(i1.partition).names()).toEqual(['SID'])
    expect(t.cookies(part(c)).jar.size).toBe(0) // unlinked
    expect(t.cookies(part(d)).jar.size).toBe(0) // other identity
    expect(t.cookies(i2.partition).jar.size).toBe(0)
    // value rotation comes back from the store side too
    t.cookies(i1.partition).page({ ...SID, value: 'v2' })
    await tick()
    expect([...t.cookies(part(b)).jar.values()][0].value).toBe('v2')
    expect([...t.cookies(part(a)).jar.values()].find((x) => x.name === 'SID')!.value).toBe('v2')
    expect(t.cookies(part(c)).jar.size).toBe(0)
  })
  it('linking gives the account the store login; an unlinked account is never touched', async () => {
    const a = acc('a'), c = acc('c')
    const t = setup([a, c])
    const i = await t.eng.create('google')
    t.cookies(i.partition).jar.set('x', SID)
    t.cookies(part(c)).jar.set('x', { ...SID, value: 'mine' })
    t.eng.attach(part(c))
    await t.eng.linkAccount('a', 'google', i.id)
    expect(t.cookies(part(a)).names()).toEqual(['SID'])
    expect([...t.cookies(part(c)).jar.values()][0].value).toBe('mine')
  })
  it('sharers on one partition are one member', async () => {
    const host = acc('h'), sharer = acc('s', { shareWith: 'h' }), b = acc('b')
    const t = setup([host, sharer, b])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('h', 'google', i.id)
    await t.eng.linkAccount('b', 'google', i.id)
    t.eng.attach('persist:h')
    t.eng.attach('persist:b')
    t.cookies('persist:b').page(SID)
    await tick()
    expect(t.cookies('persist:h').names()).toEqual(['SID'])
    expect(t.stores.has('persist:s')).toBe(false)
  })
})

describe('sign-out', () => {
  it('a provider sign-out marks the identity signed-out and clears every member and the store', async () => {
    const a = acc('a'), b = acc('b'), c = acc('c')
    const t = setup([a, b, c])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    await t.eng.linkAccount('b', 'google', i.id)
    t.eng.attach(part(a))
    t.eng.attach(part(b))
    t.cookies(part(a)).page(SID)
    t.cookies(part(a)).page({ name: 'NID', value: 'n', domain: '.google.com', path: '/' })
    t.cookies(part(c)).page({ ...SID, value: 'other' })
    await tick()
    t.cookies(part(b)).signOut([...t.cookies(part(b)).jar.values()].find((x) => x.name === 'SID')!)
    await tick()
    expect(t.eng.list()[0].state).toBe('signed-out')
    expect(JSON.parse(readFileSync(join(t.dir, 'identities.json'), 'utf8'))[0].state).toBe('signed-out')
    expect(t.cookies(part(a)).jar.size).toBe(0)
    expect(t.cookies(part(b)).jar.size).toBe(0)
    expect(t.cookies(i.partition).jar.size).toBe(0)
    expect(t.cookies(part(c)).names()).toEqual(['SID']) // unlinked untouched
    expect(t.events.filter((e) => e.type === 'signed-out')).toEqual([{ type: 'signed-out', identityId: i.id }])
  })
  it('an explicit logout of one account does not sign out the group; signing in again flips it back', async () => {
    const a = acc('a'), b = acc('b')
    const t = setup([a, b])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    await t.eng.linkAccount('b', 'google', i.id)
    t.eng.attach(part(a))
    t.eng.attach(part(b))
    t.cookies(part(a)).page(SID)
    await tick()
    await t.cookies(part(a)).remove('https://google.com/', 'SID')
    await tick()
    expect(t.cookies(part(b)).names()).toEqual(['SID'])
    expect(t.eng.list()[0].state).toBe('signed-in')
    t.cookies(part(b)).signOut([...t.cookies(part(b)).jar.values()][0])
    await tick()
    expect(t.eng.list()[0].state).toBe('signed-out')
    t.cookies(i.partition).page({ ...SID, value: 'again' })
    await tick()
    expect(t.eng.list()[0].state).toBe('signed-in')
    expect(t.cookies(part(a)).names()).toEqual(['SID'])
  })
})

describe('sign-out detection (07)', () => {
  it('an expired SID on one domain while .google.com SID remains is no sign-out', async () => {
    const a = acc('a')
    const t = setup([a])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    t.eng.attach(part(a))
    const s = t.cookies(part(a))
    s.page(SID)
    await tick()
    s.signOut({ ...SID, domain: 'accounts.google.com', hostOnly: true })
    await tick()
    await tick()
    expect(t.eng.list()[0].state).toBe('signed-in')
    expect(t.cookies(i.partition).names()).toEqual(['SID'])
  })
  it('signs out when no login cookie is left', async () => {
    const a = acc('a')
    const t = setup([a])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    t.eng.attach(part(a))
    const s = t.cookies(part(a))
    s.page(SID)
    await tick()
    s.signOut(SID)
    await tick()
    await tick()
    expect(t.eng.list()[0].state).toBe('signed-out')
  })
  it('after signing in again every member and the store hold the full set', async () => {
    const a = acc('a'), b = acc('b')
    const t = setup([a, b])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    await t.eng.linkAccount('b', 'google', i.id)
    t.eng.attach(part(a))
    t.eng.attach(part(b))
    t.cookies(part(a)).page(SID)
    await tick()
    t.cookies(part(a)).signOut(SID)
    await tick()
    await tick()
    expect(t.eng.list()[0].state).toBe('signed-out')
    // the login arrives in a, SID first and the rest are already there before the flip is seen
    const sa = t.cookies(part(a))
    sa.jar.set('n', { name: 'NID', value: 'n', domain: '.google.com', path: '/' })
    sa.jar.set('p', { name: '__Secure-1PSID', value: 'p', domain: '.google.com', path: '/' })
    sa.page(SID)
    await tick()
    await tick()
    expect(t.eng.list()[0].state).toBe('signed-in')
    for (const s of [t.cookies(part(b)), t.cookies(i.partition)]) expect(s.names()).toEqual(['NID', 'SID', '__Secure-1PSID'])
  })
})

describe('unlink / switch', () => {
  it('unlink removes provider cookies from that account only and leaves the group', async () => {
    const a = acc('a'), b = acc('b')
    const t = setup([a, b])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    await t.eng.linkAccount('b', 'google', i.id)
    t.eng.attach(part(a))
    t.eng.attach(part(b))
    t.cookies(part(a)).page(SID)
    t.cookies(part(a)).page(REDDIT)
    await tick()
    await t.eng.linkAccount('a', 'google', null)
    expect(a.signIn).toBeUndefined()
    expect(t.cookies(part(a)).names()).toEqual(['reddit_session'])
    expect(t.cookies(part(b)).names()).toEqual(['SID'])
    expect(t.cookies(i.partition).names()).toEqual(['SID'])
    expect(t.eng.list()[0].state).toBe('signed-in')
    // no longer in the group
    t.cookies(part(b)).page({ ...SID, value: 'v3' })
    await tick()
    expect(t.cookies(part(a)).names()).toEqual(['reddit_session'])
  })
  it('switching identity swaps the cookies and leaves the old store alone', async () => {
    const a = acc('a')
    const t = setup([a])
    const i1 = await t.eng.create('google')
    const i2 = await t.eng.create('google')
    t.cookies(i1.partition).jar.set('x', { ...SID, value: 'one' })
    t.cookies(i2.partition).jar.set('x', { ...SID, value: 'two' })
    await t.eng.linkAccount('a', 'google', i1.id)
    expect([...t.cookies(part(a)).jar.values()][0].value).toBe('one')
    await t.eng.linkAccount('a', 'google', i2.id)
    expect(a.signIn).toEqual({ google: i2.id })
    expect([...t.cookies(part(a)).jar.values()].map((c) => c.value)).toEqual(['two'])
    expect([...t.cookies(i1.partition).jar.values()][0].value).toBe('one')
  })
})

describe('remove identity', () => {
  it('unlinks every linked account, clears and deletes the store, drops it from the file', async () => {
    const a = acc('a'), b = acc('b'), c = acc('c')
    const t = setup([a, b, c])
    const i = await t.eng.create('google')
    const keep = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    await t.eng.linkAccount('b', 'google', i.id)
    await t.eng.linkAccount('c', 'google', keep.id)
    t.cookies(i.partition).jar.set('x', SID)
    t.cookies(part(a)).jar.set('x', SID)
    t.cookies(part(b)).jar.set('x', SID)
    t.cookies(part(c)).jar.set('x', SID)
    await t.eng.remove(i.id)
    expect(a.signIn).toBeUndefined()
    expect(b.signIn).toBeUndefined()
    expect(c.signIn).toEqual({ google: keep.id })
    expect(t.cookies(part(a)).jar.size + t.cookies(part(b)).jar.size).toBe(0)
    expect(t.cookies(part(c)).jar.size).toBe(1)
    expect(t.cookies(i.partition).jar.size).toBe(0)
    expect(t.destroyed).toEqual([i.partition])
    expect(t.eng.list().map((x) => x.id)).toEqual([keep.id])
    expect(loadIdentities(t.dir).map((x) => x.id)).toEqual([keep.id])
  })
})

describe('migration (D74)', () => {
  const OLD = 'persist:google-signin'
  it('an old store with a Google login becomes an unlinked "Google 1" holding its cookies; the old store is deleted', async () => {
    const a = acc('a')
    const t = setup([a])
    t.cookies(OLD).jar.set('x', SID)
    t.cookies(OLD).jar.set('y', { ...SID, name: 'NID', value: 'n' })
    writeFileSync(join(t.dir, 'settings.json'), JSON.stringify({ shareGoogleSignIn: true, dnd: true }))
    await t.eng.migrate()
    const [i] = t.eng.list()
    expect(i).toMatchObject({ provider: 'google', label: 'Google 1', state: 'signed-in' })
    expect(t.cookies(`persist:idp-${i.id}`).names()).toEqual(['NID', 'SID'])
    expect(t.destroyed).toEqual([OLD])
    expect(a.signIn).toBeUndefined()
    expect(t.stores.has(part(a))).toBe(false) // nothing copied into any account
    expect(JSON.parse(readFileSync(join(t.dir, 'settings.json'), 'utf8'))).toEqual({ dnd: true })
    await t.eng.migrate() // second run: nothing new
    expect(t.eng.list()).toHaveLength(1)
  })
  it('a failing get throws, keeps the old store and creates no identity', async () => {
    const t = setup([])
    t.cookies(OLD).jar.set('x', SID)
    t.cookies(OLD).get = async () => {
      throw new Error('boom')
    }
    await expect(t.eng.migrate()).rejects.toThrow('boom')
    expect(t.destroyed).toEqual([])
    expect(t.eng.list()).toEqual([])
  })
  it('a failing set keeps the old store and rolls the identity back; a retry makes "Google 1" again', async () => {
    const t = setup([])
    t.cookies(OLD).jar.set('x', SID)
    t.cookies(OLD).jar.set('y', { ...SID, name: 'NID', value: 'n' })
    const idp = t.cookies('persist:idp-id1')
    const realSet = idp.set
    idp.set = async (d) => {
      if (d.name === 'NID') throw new Error('disk')
      return realSet(d)
    }
    await expect(t.eng.migrate()).rejects.toThrow()
    expect(t.destroyed).not.toContain(OLD)
    expect(t.eng.list()).toEqual([])
    expect(existsSync(join(t.dir, 'identities.json'))).toBe(false)
    idp.set = realSet
    await t.eng.migrate()
    expect(t.eng.list().map((i) => i.label)).toEqual(['Google 1'])
    expect(t.destroyed).toContain(OLD)
  })
  it('deletes the old store only when the new one verifies', async () => {
    const t = setup([])
    t.cookies(OLD).jar.set('x', SID)
    const idp = t.cookies('persist:idp-id1')
    idp.set = async () => {} // claims success, stores nothing
    await expect(t.eng.migrate()).rejects.toThrow()
    expect(t.destroyed).not.toContain(OLD)
    expect(t.eng.list()).toEqual([])
  })
  it('a failed delete after a good copy never makes a second identity on the next start', async () => {
    const t = setup([])
    t.cookies(OLD).jar.set('x', SID)
    t.hooks.failDestroy = (p) => p === OLD
    await expect(t.eng.migrate()).rejects.toThrow('rm failed')
    expect(t.eng.list().map((i) => i.label)).toEqual(['Google 1'])
    t.hooks.failDestroy = undefined
    await t.eng.migrate()
    expect(t.eng.list().map((i) => i.label)).toEqual(['Google 1'])
    expect(t.destroyed).toContain(OLD)
  })
  it('an empty old store (no login) is just deleted', async () => {
    const t = setup([])
    t.cookies(OLD).jar.set('x', { name: 'NID', value: 'n', domain: '.google.com', path: '/' })
    await t.eng.migrate()
    expect(t.eng.list()).toEqual([])
    expect(t.destroyed).toEqual([OLD])
    expect(existsSync(join(t.dir, 'identities.json'))).toBe(false)
  })
})

describe("'none' (Just this account)", () => {
  it('is stored, never clears the account\'s own cookies, never syncs, and can be reset', async () => {
    const a = acc('a'), b = acc('b')
    const t = setup([a, b])
    t.cookies(part(a)).page(SID)
    await t.eng.linkAccount('a', 'google', 'none')
    expect(a.signIn).toEqual({ google: 'none' })
    expect(t.cookies(part(a)).names()).toEqual(['SID'])
    t.eng.attach(part(a))
    t.cookies(part(a)).page({ ...SID, value: 'v2' })
    await tick()
    expect(t.cookies(part(b)).names()).toEqual([])
    await t.eng.linkAccount('a', 'google', null)
    expect(a.signIn).toBeUndefined()
    expect(t.cookies(part(a)).names()).toEqual(['SID'])
  })
  it('a login in a group with an auto label emits login; a user label does not', async () => {
    const a = acc('a')
    const t = setup([a])
    const i = await t.eng.create('google')
    await t.eng.linkAccount('a', 'google', i.id)
    t.eng.attach(part(a))
    t.cookies(part(a)).page(SID)
    expect(t.events.some((e) => e.type === 'login' && e.identityId === i.id)).toBe(true)
    expect(t.eng.detected(i.id, 'me@x.com')).toBe(true)
    expect(t.eng.list()[0].label).toBe('me@x.com')
    expect(t.eng.detected(i.id, 'other@x.com')).toBe(false)
    expect(t.eng.list()[0].label).toBe('me@x.com')
    t.events.length = 0
    t.cookies(part(a)).page({ ...SID, value: 'v3' })
    expect(t.events.some((e) => e.type === 'login')).toBe(false)
  })
})

describe('link clears the account cookies first (08)', () => {
  async function run(from: 'none' | 'unlinked', signedOut: boolean) {
    const accounts = [acc('a', from === 'none' ? { signIn: { google: 'none' } } : {}), acc('b')]
    const t = setup(accounts)
    const made = await t.eng.create('google')
    await t.eng.linkAccount('b', 'google', made.id)
    if (signedOut) await signOutIdentity(t, made.id)
    t.cookies(part(accounts[0])).jar.set('.google.com|/|SID', { ...SID, value: 'own' })
    t.cookies(part(accounts[0])).jar.set('.google.com|/|HSID', { ...SID, name: 'HSID', value: 'own' })
    await t.eng.linkAccount('a', 'google', made.id)
    await tick()
    return { t, made, accounts }
  }
  async function signOutIdentity(t: ReturnType<typeof setup>, id: string) {
    // an expiry in the identity's own store with no login left signs it out
    const s = t.cookies(`persist:idp-${id}`)
    s.signOut(SID)
    await tick()
    await tick()
  }
  for (const from of ['none', 'unlinked'] as const)
    for (const signedOut of [false, true])
      it(`${from} account with its own SID -> ${signedOut ? 'signed-out' : 'new signed-in'} identity: the SID never spreads`, async () => {
        const { t, made, accounts } = await run(from, signedOut)
        expect(t.eng.list().find((i) => i.id === made.id)!.state).toBe(signedOut ? 'signed-out' : 'signed-in')
        expect(t.cookies(part(accounts[0])).names()).toEqual([])
        expect(t.cookies(part(accounts[1])).names()).toEqual([])
        expect(t.cookies(`persist:idp-${made.id}`).names()).toEqual([])
      })
  it('switching from another identity still clears the old login', async () => {
    const accounts = [acc('a')]
    const t = setup(accounts)
    const i1 = await t.eng.create('google')
    const i2 = await t.eng.create('google')
    t.cookies(`persist:idp-${i1.id}`).jar.set('.google.com|/|SID', SID)
    await t.eng.linkAccount('a', 'google', i1.id)
    expect(t.cookies(part(accounts[0])).names()).toEqual(['SID'])
    await t.eng.linkAccount('a', 'google', i2.id)
    expect(t.cookies(part(accounts[0])).names()).toEqual([])
  })
})
