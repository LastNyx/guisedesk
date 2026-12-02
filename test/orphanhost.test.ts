// @vitest-environment jsdom
// Ticket 10: one partition host everywhere; removing a host hands everything over.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import AccountSheet from '../src/renderer/src/AccountSheet.vue'
import SettingsExtensions from '../src/renderer/src/SettingsExtensions.vue'
import SettingsSignIn from '../src/renderer/src/SettingsSignIn.vue'
import { applyHandOver, loadAccounts, loadProxyAuth, saveAccounts, saveProxyAuth, setProxyAuthCodec } from '../src/main/accounts'
import { toggleHost, wantedForPartition } from '../src/main/extensions'
import { linkedIdentity } from '../src/main/identities'
import { credentialForAccount, effectiveProxy } from '../src/main/proxy'
import { handOverHost, isPartitionHost, partitionHost } from '../src/main/sharing'
import { signInTarget } from '../src/main/signin'
import { checkLink } from '../src/main/validate'
import { createQuitFlush } from '../src/main/quitflush'

const EXT = 'a'.repeat(32)
const EXT2 = 'b'.repeat(32)
// Host "h" was removed: s1 and s2 still say shareWith 'h'; s1 is first, so it is the host.
const after = [
  { id: 's1', shareWith: 'h', extensions: [EXT], signIn: { google: 'i1' }, proxy: 'http://p.local:8080' },
  { id: 's2', shareWith: 'h' }
]
const whole = [{ id: 'h', proxy: 'http://p.local:8080' }, { id: 's', shareWith: 'h' }]

describe('partitionHost / isPartitionHost', () => {
  it('a normal host and sharer', () => {
    expect(partitionHost(whole[1], whole)?.id).toBe('h')
    expect(isPartitionHost(whole[0], whole)).toBe(true)
    expect(isPartitionHost(whole[1], whole)).toBe(false)
  })
  it('after the host is gone the first remaining member is host', () => {
    expect(partitionHost(after[1], after)?.id).toBe('s1')
    expect(isPartitionHost(after[0], after)).toBe(true)
    expect(isPartitionHost(after[1], after)).toBe(false)
  })
})

describe('after removing a host: the first member is host in identities, proxy, extensions', () => {
  it('identities: link read via the new host, checkLink allows it only there', () => {
    expect(linkedIdentity(after as never, 's2', 'google')).toBe('i1')
    expect(checkLink(after, [{ id: 'i1', provider: 'google' }], 's1', 'google', 'i1')).toBeNull()
    expect(checkLink(after, [{ id: 'i1', provider: 'google' }], 's2', 'google', 'i1')).toMatch(/shares its login/)
  })
  it('signInTarget: the new host', () => {
    expect(signInTarget(after, 's2', 'google')).toEqual({ action: 'open', hostId: 's1' })
  })
  it('proxy: effectiveProxy and credentials follow the new host', () => {
    expect(effectiveProxy(after[1], after)).toBe('http://p.local:8080')
    const auth = { s1: { username: 'u', password: 'p' } }
    expect(credentialForAccount(after as never, auth, 's2', 'p.local', 8080)).toEqual(auth.s1)
    expect(credentialForAccount(after as never, auth, 's1', 'p.local', 8080)).toEqual(auth.s1)
  })
  it('extensions', () => {
    expect(wantedForPartition(after[1], after, [EXT])).toEqual([EXT])
    expect(toggleHost(after, 's1')?.id).toBe('s1')
    expect(toggleHost(after, 's2')).toBeNull()
  })
})

describe('handOverHost', () => {
  const before = [
    { id: 'h', extensions: [EXT], signIn: { google: 'i1' }, proxy: 'http://p.local:8080' },
    { id: 's1', shareWith: 'h', extensions: [EXT2] },
    { id: 's2', shareWith: 'h' }
  ]
  it('moves extensions (union), signIn and proxy to the first remaining member', () => {
    expect(handOverHost('h', before)).toEqual({ id: 's1', extensions: [EXT, EXT2], signIn: { google: 'i1' }, proxy: 'http://p.local:8080' })
  })
  it('nothing for a sharer or a lone host', () => {
    expect(handOverHost('s1', before)).toBeNull()
    expect(handOverHost('h', [before[0]])).toBeNull()
  })
  it('an empty host still hands over, clearing the new host\'s own leftovers', () => {
    const accts = [{ id: 'h' }, { id: 's', shareWith: 'h', signIn: { google: 'old' }, proxy: 'http://old:1' }]
    expect(handOverHost('h', accts)).toEqual({ id: 's', extensions: [] })
    const dir = mkdtempSync(join(tmpdir(), 'gd-fix10-'))
    setProxyAuthCodec(undefined)
    saveAccounts(dir, accts as never)
    saveProxyAuth(dir, 's', { username: 'old', password: 'x' })
    applyHandOver(dir, handOverHost('h', accts)!, 'h')
    const s = loadAccounts(dir).find((a) => a.id === 's')!
    expect(s.signIn).toBeUndefined()
    expect(s.proxy).toBeUndefined()
    expect(loadProxyAuth(dir)).toEqual({})
  })
  it('removing the stand-in host hands over again (H, then S1): S2 keeps the settings', () => {
    const afterH = before.slice(1).map((a) => (a.id === 's1' ? { ...a, ...handOverHost('h', before)! } : a))
    expect(isPartitionHost(afterH[0], afterH)).toBe(true)
    expect(handOverHost('s1', afterH)).toEqual({ id: 's2', extensions: [EXT, EXT2], signIn: { google: 'i1' }, proxy: 'http://p.local:8080' })
    expect(handOverHost('s2', afterH)).toBeNull() // s2 is a sharer while s1 is host
  })
  it('applyHandOver writes the accounts and re-keys the proxy-auth entry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gd-fix10-'))
    setProxyAuthCodec(undefined)
    saveAccounts(dir, before as never)
    saveProxyAuth(dir, 'h', { username: 'u', password: 'p' })
    const h = handOverHost('h', before)!
    applyHandOver(dir, h, 'h')
    const s1 = loadAccounts(dir).find((a) => a.id === 's1')!
    expect(s1.extensions).toEqual([EXT, EXT2])
    expect(s1.signIn).toEqual({ google: 'i1' })
    expect(s1.proxy).toBe('http://p.local:8080')
    expect(loadProxyAuth(dir)).toEqual({ s1: { username: 'u', password: 'p' } })
  })
})

describe('quit flush survives a throwing flushAll', () => {
  it('still exits once', async () => {
    const exit = vi.fn()
    const q = createQuitFlush({
      flushAll: () => {
        throw new Error('boom')
      },
      exit,
      timeoutMs: 3000
    })
    const e = { preventDefault: vi.fn() }
    q.beforeQuit(e)
    await q.done()
    expect(exit).toHaveBeenCalledWith(0)
    expect(exit).toHaveBeenCalledTimes(1)
  })
})

const base = { serviceId: 'instagram', colour: '#000' }
describe('sheet and settings use isHost / hostId', () => {
  it('sheet: a former sharer (isHost true) can edit proxy and link', () => {
    const acc = { ...base, id: 's1', label: 'S1', shareWith: 'h', isHost: true, hostId: 's1' }
    const w = mount(AccountSheet, { props: { account: acc, accounts: [acc], identities: [] } as never })
    expect(w.find('.follow').exists()).toBe(false)
    expect(w.find('.signin .edit').exists()).toBe(true)
  })
  it('sheet: a sharer uses hostId for the labels', () => {
    const host = { ...base, id: 's1', label: 'First', shareWith: 'h', isHost: true, hostId: 's1' }
    const acc = { ...base, id: 's2', label: 'S2', shareWith: 'h', isHost: false, hostId: 's1' }
    const w = mount(AccountSheet, { props: { account: acc, accounts: [host, acc], identities: [] } as never })
    expect(w.find('.follow').text()).toContain('First')
    expect(w.find('.signin').text()).toContain('Set on First')
    expect(w.find('.signin .edit').exists()).toBe(false)
  })
  it('settings extensions: toggle for the new host, read-only with its name for the other', async () => {
    const row = { id: EXT, name: 'Ext', version: '1' }
    const s1 = { ...base, id: 's1', label: 'First', order: 0, shareWith: 'h', isHost: true, hostId: 's1', extensions: [EXT] }
    const s2 = { ...base, id: 's2', label: 'Second', order: 1, shareWith: 'h', isHost: false, hostId: 's1' }
    ;(window as unknown as { guisedesk: unknown }).guisedesk = { extensions: async () => [row], setExtension: vi.fn() }
    const w = mount(SettingsExtensions, { props: { accounts: [s1, s2] } })
    await flushPromises()
    const rows = w.findAll('.sr')
    const r1 = rows.find((r) => r.text().includes('First'))!
    const r2 = rows.find((r) => r.text().includes('Second'))!
    expect(r1.find('.tg').exists()).toBe(true)
    expect(r2.find('.tg').exists()).toBe(false)
    expect(r2.text()).toContain('Set on First')
    expect(r2.text()).toContain('On')
  })
  it('settings sign-in counts the new host as linked', async () => {
    ;(window as unknown as { guisedesk: unknown }).guisedesk = {
      identities: async () => [{ id: 'i1', provider: 'google', label: 'ann@x.com', state: 'signed-in' }],
      onIdentities: vi.fn()
    }
    const accounts = [
      { id: 's1', label: 'First', shareWith: 'h', isHost: true, hostId: 's1', signIn: { google: 'i1' } },
      { id: 's2', label: 'Second', shareWith: 'h', isHost: false, hostId: 's1' }
    ]
    const w = mount(SettingsSignIn, { props: { accounts } })
    await flushPromises()
    expect(w.text()).toContain('1 account')
  })
})
