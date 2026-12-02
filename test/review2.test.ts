// @vitest-environment jsdom
// Ticket 08: batch-2 review fixes (items 4, 5, 6; 1-3 live in extensions/identities tests).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { applyPendingRestore, buildBackupArchive, prepareRestore } from '../src/main/backup'
import { resolvePick } from '../src/main/signin'
import AccountSheet from '../src/renderer/src/AccountSheet.vue'
import App from '../src/renderer/src/App.vue'
import SignInPicker from '../src/renderer/src/SignInPicker.vue'

const idOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)
const held = { hostId: 'h', provider: 'google' }

describe('resolvePick: the link is independent of the pop-up window (08)', () => {
  const mk = () => ({ idOk, link: vi.fn(async () => {}), create: vi.fn(async () => 'new1'), log: vi.fn() })
  it('identity / new / none link the host; cancel and junk do not', async () => {
    const d = mk()
    expect(await resolvePick(held, { kind: 'identity', id: 'i1' }, d)).toBe('load')
    expect(d.link).toHaveBeenLastCalledWith('h', 'google', 'i1')
    expect(await resolvePick(held, { kind: 'new' }, d)).toBe('load')
    expect(d.link).toHaveBeenLastCalledWith('h', 'google', 'new1')
    expect(await resolvePick(held, { kind: 'none' }, d)).toBe('none')
    expect(d.link).toHaveBeenLastCalledWith('h', 'google', 'none')
    const n = d.link.mock.calls.length
    expect(await resolvePick(held, null, d)).toBe('close')
    expect(await resolvePick(held, { kind: 'identity', id: '../x' }, d)).toBe('close')
    expect(d.link.mock.calls.length).toBe(n)
  })
  it('a failing link reports failed and logs', async () => {
    const d = { ...mk(), link: vi.fn(async () => { throw new Error('nope') }) }
    expect(await resolvePick(held, { kind: 'none' }, d)).toBe('failed')
    expect(d.log).toHaveBeenCalled()
  })
})

describe('App closes the picker when main says the pop-up is gone (08)', () => {
  it('signin:pick-gone for the open picker closes it without answering; other ids are ignored', async () => {
    let ask: (r: unknown) => void = () => {}
    let gone: (id: number) => void = () => {}
    const bridge = {
      lockState: async () => ({ state: 'unlocked' }), onLock: () => {},
      state: async () => ({ accounts: [], selectedId: undefined, disabledServices: [] }),
      unread: async () => ({}), onUnread: () => {}, onSelected: () => {}, onOpenSettings: () => {},
      sleep: async () => ({}), onSleep: () => {}, onSidebar: () => {}, onZoom: () => {}, onUpdate: () => {},
      updateState: async () => ({ state: 'none' }), dialog: vi.fn(), chooseLink: vi.fn(), onLinkChoose: () => {},
      onRowMenuPick: () => {},
      identities: async () => [], onIdentities: () => {},
      onSignInPick: (cb: (r: unknown) => void) => (ask = cb), onSignInGone: (cb: (id: number) => void) => (gone = cb), chooseSignIn: vi.fn()
    }
    ;(window as unknown as { guisedesk: unknown }).guisedesk = bridge
    const w = mount(App)
    await flushPromises()
    ask({ id: 7, account: 'Work', provider: 'google', options: [] })
    await flushPromises()
    expect(w.findComponent(SignInPicker).exists()).toBe(true)
    gone(6)
    await flushPromises()
    expect(w.findComponent(SignInPicker).exists()).toBe(true)
    gone(7)
    await flushPromises()
    expect(w.findComponent(SignInPicker).exists()).toBe(false)
    expect(bridge.dialog).toHaveBeenLastCalledWith(false)
    expect(bridge.chooseSignIn).not.toHaveBeenCalled()
  })
})

describe('AccountSheet proxy warning uses the effective proxy (08)', () => {
  const ids = [{ id: 'i1', provider: 'google', label: 'ann@x.com', state: 'signed-in' as const }]
  const base = { serviceId: 'gmail', colour: '#000' }
  const open = async (account: object, accounts: object[]) => {
    const w = mount(AccountSheet, { props: { account, accounts, identities: ids } as never })
    await w.find('.signin .edit').trigger('click')
    return w
  }
  it('a host on the same proxy as the identity member: no warning; a different one: warning', async () => {
    const member = { ...base, id: 'm', label: 'M', proxy: 'socks5://p:1', signIn: { google: 'i1' } }
    const same = await open({ ...base, id: 'a', label: 'A', proxy: 'socks5://p:1' }, [member])
    expect(same.find('.row.idn').text()).not.toContain('different proxy')
    const diff = await open({ ...base, id: 'a', label: 'A', proxy: 'socks5://q:2' }, [member])
    expect(diff.find('.row.idn').text()).toContain('different proxy')
  })
  it('a sharer counts with its host proxy', async () => {
    const host = { ...base, id: 'h', label: 'H', proxy: 'socks5://p:1' }
    const sharer = { ...base, id: 's', label: 'S', shareWith: 'h' }
    const member = { ...base, id: 'm', label: 'M', proxy: 'socks5://p:1', signIn: { google: 'i1' } }
    // sheet account is the sharer (own proxy field empty): effective = host's = same as member
    const w = mount(AccountSheet, { props: { account: sharer, accounts: [host, member], identities: ids } as never })
    expect((w.vm as unknown as { options: { proxyDiffers: boolean }[] }).options.map((o) => o.proxyDiffers)).toEqual([false])
  })
})

describe('restore keeps none links as-is (08)', () => {
  it('none stays when there are no identities at all; a missing identity is still dropped', () => {
    const src = mkdtempSync(join(tmpdir(), 'gd-r2-'))
    writeFileSync(join(src, 'accounts.json'), JSON.stringify([
      { id: 'n', serviceId: 'x', label: 'N', colour: '#fff', order: 0, signIn: { google: 'none' } },
      { id: 'g', serviceId: 'x', label: 'G', colour: '#fff', order: 1, signIn: { google: 'gone' } }
    ]))
    const made = buildBackupArchive({ dataDir: src, includeLogins: false, password: 'longenough', version: '1', params: { N: 1024, r: 8, p: 1 } })
    const file = join(src, 'b.gdbackup')
    writeFileSync(file, made.bytes)
    const dst = mkdtempSync(join(tmpdir(), 'gd-r2-'))
    prepareRestore({ dataDir: dst, file, password: 'longenough' })
    applyPendingRestore(dst)
    const accs = JSON.parse(readFileSync(join(dst, 'accounts.json'), 'utf8'))
    expect(accs[0].signIn).toEqual({ google: 'none' })
    expect('signIn' in accs[1]).toBe(false)
  })
})
