// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import AccountSheet from '../src/renderer/src/AccountSheet.vue'
import App from '../src/renderer/src/App.vue'
import SettingsSignIn from '../src/renderer/src/SettingsSignIn.vue'
import SignInPicker from '../src/renderer/src/SignInPicker.vue'
import { pickerOptions, signInTarget, signInWindow } from '../src/main/signin'
import { providerForSignInUrl } from '../src/main/providers'
import { isAutoLabel, parseListAccounts } from '../src/main/identities'
import { checkLink } from '../src/main/validate'

const ids = [
  { id: 'i1', provider: 'google', label: 'ann@x.com', state: 'signed-in' as const },
  { id: 'i2', provider: 'google', label: 'Google 2', state: 'signed-out' as const }
]
const opts = [
  { id: 'i1', label: 'ann@x.com', state: 'signed-in' as const, proxyDiffers: false },
  { id: 'i2', label: 'Google 2', state: 'signed-out' as const, proxyDiffers: true }
]

describe('SignInPicker', () => {
  const w = mount(SignInPicker, { props: { account: 'Work Gmail', provider: 'Google', options: opts } })
  it('lists identities with state, the proxy line only where it differs, and the three fixed choices', () => {
    const rows = w.findAll('.row.idn')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ann@x.com')
    expect(rows[1].text()).toContain('Signed out')
    expect(rows[0].text()).not.toContain('different proxy')
    expect(rows[1].text()).toContain('Google may ask you to verify: this account uses a different proxy.')
    const btns = w.findAll('.btn').map((b) => b.text())
    expect(btns).toEqual(['Add new Google account', "Just this account, don't save", 'Cancel'])
  })
  it('emits the right choice for each action, null for Esc and backdrop', async () => {
    await w.findAll('.row.idn')[1].trigger('click')
    const b = (t: string) => w.findAll('.btn').find((x) => x.text() === t)!
    await b('Add new Google account').trigger('click')
    await b("Just this account, don't save").trigger('click')
    await b('Cancel').trigger('click')
    await w.find('.veil').trigger('keydown', { key: 'Escape' })
    await w.find('.veil').trigger('click')
    expect(w.emitted('choose')).toEqual([[{ kind: 'identity', id: 'i2' }], [{ kind: 'new' }], [{ kind: 'none' }], [null], [null], [null]])
  })
})

describe('signInTarget (picker or open)', () => {
  const a = (id: string, extra = {}) => ({ id, serviceId: 'gmail', label: id, colour: '#000', order: 0, ...extra })
  it('unlinked -> picker; linked -> open; none -> open; sharer follows its host', () => {
    const list = [a('h'), a('l', { signIn: { google: 'i1' } }), a('n', { signIn: { google: 'none' } }), a('s', { shareWith: 'h' }), a('s2', { shareWith: 'l' })]
    expect(signInTarget(list, 'h', 'google')).toEqual({ action: 'picker', hostId: 'h' })
    expect(signInTarget(list, 'l', 'google')).toEqual({ action: 'open', hostId: 'l' })
    expect(signInTarget(list, 'n', 'google')).toEqual({ action: 'open', hostId: 'n' })
    expect(signInTarget(list, 's', 'google')).toEqual({ action: 'picker', hostId: 'h' })
    expect(signInTarget(list, 's2', 'google')).toEqual({ action: 'open', hostId: 'l' })
    expect(signInTarget(list, 'zz', 'google').action).toBe('open')
  })
  it('only google sign-in urls trigger the provider', () => {
    expect(providerForSignInUrl('https://accounts.google.com/o/oauth2/auth')).toBe('google')
    expect(providerForSignInUrl('https://accounts.google.com.evil.io/')).toBeUndefined()
    expect(providerForSignInUrl('https://www.facebook.com/dialog/oauth')).toBeUndefined()
  })
  it('a held pop-up starts hidden', () => {
    expect(signInWindow('persist:a', true).overrideBrowserWindowOptions.show).toBe(false)
    expect(signInWindow('persist:a').overrideBrowserWindowOptions).not.toHaveProperty('show')
  })
})

describe('pickerOptions (D73)', () => {
  const a = (id: string, extra = {}) => ({ id, serviceId: 'gmail', label: id, colour: '#000', order: 0, ...extra })
  it('flags an identity whose other linked accounts use another proxy', () => {
    const list = [a('me', { proxy: 'socks5://p:1' }), a('o1', { signIn: { google: 'i1' } }), a('o2', { signIn: { google: 'i2' }, proxy: 'socks5://p:1' })]
    const r = pickerOptions(list, ids, 'me', 'google', (x) => (x as { proxy?: string }).proxy)
    expect(r.map((o) => [o.id, o.proxyDiffers])).toEqual([['i1', true], ['i2', false]])
  })
  it('an identity nobody else uses never warns', () => {
    const r = pickerOptions([a('me', { proxy: 'socks5://p:1' })], ids, 'me', 'google', (x) => (x as { proxy?: string }).proxy)
    expect(r.every((o) => !o.proxyDiffers)).toBe(true)
  })
})

describe("'none' sentinel and the label rule", () => {
  it('checkLink accepts none without a saved identity', () => {
    expect(checkLink([{ id: 'a' }], [], 'a', 'google', 'none')).toBeNull()
    expect(checkLink([{ id: 'a' }], [], 'a', 'google', 'zzz')).toBe('Unknown sign-in account')
  })
  it('only an auto label ("Google N") may be replaced by the detected email', () => {
    expect(isAutoLabel('Google 3', 'google')).toBe(true)
    expect(isAutoLabel('Google', 'google')).toBe(false)
    expect(isAutoLabel('Work', 'google')).toBe(false)
    expect(isAutoLabel('ann@x.com', 'google')).toBe(false)
  })
  it('reads the first signed-in email from ListAccounts', () => {
    expect(parseListAccounts('["gaia.l.a.r",[["gaia.l.a",1,"Ann","Ann.B@Example.com","https://x",1,1,0]]]')).toBe('ann.b@example.com')
    expect(parseListAccounts('["gaia.l.a.r",[]]')).toBeUndefined()
    expect(parseListAccounts('<html>')).toBeUndefined()
  })
})

const sheetAccount = (extra = {}) => ({ id: 'a1', serviceId: 'gmail', label: 'Work', colour: '#6d5bd0', ...extra })
const sheet = (account: object, accounts: object[] = []) => mount(AccountSheet, { props: { account, accounts, identities: ids } as never })

describe('AccountSheet Google sign-in field', () => {
  it('shows Not linked, the identity label, or This account only', () => {
    expect(sheet(sheetAccount()).find('.signin .sv').text()).toBe('Not linked')
    expect(sheet(sheetAccount({ signIn: { google: 'i1' } })).find('.signin .sv').text()).toBe('ann@x.com')
    expect(sheet(sheetAccount({ signIn: { google: 'none' } })).find('.signin .sv').text()).toBe('This account only')
  })
  it('Change opens the picker and emits the choice; Unlink confirms first', async () => {
    const w = sheet(sheetAccount({ signIn: { google: 'i1' } }))
    await w.find('.signin .edit').trigger('click')
    await w.find('.row.idn').trigger('click')
    expect(w.emitted('signin')).toEqual([[{ kind: 'identity', id: 'i1' }]])
    expect(w.findComponent(SignInPicker).exists()).toBe(false)
    await w.find('.signin .unl').trigger('click')
    expect(w.find('.signin .confirm').text()).toContain('Signs this account out of ann@x.com')
    expect(w.emitted('signin')).toHaveLength(1)
    await w.find('.signin .confirm .dng').trigger('click')
    expect(w.emitted('signin')![1]).toEqual([{ kind: 'unlink' }])
  })
  it('a sharer shows its host link read-only', () => {
    const host = sheetAccount({ id: 'h', label: 'Main', signIn: { google: 'i1' } })
    const w = sheet(sheetAccount({ shareWith: 'h' }), [host])
    expect(w.find('.signin .sv').text()).toBe('ann@x.com')
    expect(w.find('.signin').text()).toContain('Set on Main')
    expect(w.find('.signin .edit').exists()).toBe(false)
    expect(w.find('.signin .unl').exists()).toBe(false)
  })
  it('not shown for services that have no Google sign-in? (always shown for every account)', () => {
    expect(sheet(sheetAccount({ serviceId: 'whatsapp' })).find('.signin').exists()).toBe(true)
  })
})

describe('Settings > Sign-in accounts', () => {
  const accounts = [
    { id: 'a1', serviceId: 'gmail', label: 'Work', colour: '#000', order: 0, signIn: { google: 'i1' } },
    { id: 'a2', serviceId: 'youtube', label: 'Tube', colour: '#000', order: 1, signIn: { google: 'i1' } },
    { id: 'a3', serviceId: 'gmail', label: 'Solo', colour: '#000', order: 2 }
  ]
  const bridge = () => ({
    identities: vi.fn(async () => ids),
    onIdentities: vi.fn(),
    renameIdentity: vi.fn(async () => ({ ok: true })),
    removeIdentity: vi.fn(async () => ({ ok: true })),
    signInAgain: vi.fn()
  })
  it('lists label, state and linked count; signed-out gets Sign in again', async () => {
    const b = bridge()
    ;(window as unknown as { guisedesk: unknown }).guisedesk = b
    const w = mount(SettingsSignIn, { props: { accounts } })
    await flushPromises()
    const rows = w.findAll('.idrow')
    expect(rows).toHaveLength(2)
    expect(rows[0].find('.nm').text()).toBe('ann@x.com')
    expect(rows[0].text()).toContain('2 accounts')
    expect(rows[1].text()).toContain('Signed out')
    expect(rows[1].text()).toContain('0 accounts')
    expect(rows[0].find('.again').exists()).toBe(false)
    await rows[1].find('.again').trigger('click')
    expect(b.signInAgain).toHaveBeenCalledWith('i2')
  })
  it('Rename edits inline and saves on Enter', async () => {
    const b = bridge()
    ;(window as unknown as { guisedesk: unknown }).guisedesk = b
    const w = mount(SettingsSignIn, { props: { accounts } })
    await flushPromises()
    await w.findAll('.idrow')[0].find('.rn').trigger('click')
    const inp = w.find('.idrow input')
    await inp.setValue('Ann work')
    await inp.trigger('keydown', { key: 'Enter' })
    expect(b.renameIdentity).toHaveBeenCalledWith('i1', 'Ann work')
  })
  it('Remove confirms with the linked accounts listed, then removes', async () => {
    const b = bridge()
    ;(window as unknown as { guisedesk: unknown }).guisedesk = b
    const w = mount(SettingsSignIn, { props: { accounts } })
    await flushPromises()
    await w.findAll('.idrow')[0].find('.rm').trigger('click')
    const c = w.find('.confirm').text()
    expect(c).toContain('Work')
    expect(c).toContain('Tube')
    expect(c).not.toContain('Solo')
    expect(b.removeIdentity).not.toHaveBeenCalled()
    await w.find('.confirm .dng').trigger('click')
    expect(b.removeIdentity).toHaveBeenCalledWith('i1')
  })
  it('empty state explains itself and follows identities:changed', async () => {
    const b = bridge()
    b.identities.mockResolvedValue([])
    ;(window as unknown as { guisedesk: unknown }).guisedesk = b
    const w = mount(SettingsSignIn, { props: { accounts } })
    await flushPromises()
    expect(w.find('.empty').text()).toContain('first Google sign-in')
    ;(b.onIdentities.mock.calls[0][0] as (l: unknown[]) => void)(ids)
    await flushPromises()
    expect(w.findAll('.idrow')).toHaveLength(2)
  })
})

describe('App sign-in picker', () => {
  it('shows the picker when main holds a pop-up, answers with its id, detaches the view and clears', async () => {
    let ask: (r: unknown) => void = () => {}
    const bridge = {
      lockState: async () => ({ state: 'unlocked' }), onLock: () => {},
      state: async () => ({ accounts: [], selectedId: undefined, disabledServices: [] }),
      unread: async () => ({}), onUnread: () => {}, onSelected: () => {}, onOpenSettings: () => {},
      sleep: async () => ({}), onSleep: () => {}, onSidebar: () => {}, onZoom: () => {}, onUpdate: () => {},
      updateState: async () => ({ state: 'none' }), dialog: vi.fn(), chooseLink: vi.fn(), onLinkChoose: () => {},
      onRowMenuPick: () => {},
      identities: async () => ids, onIdentities: () => {},
      onSignInPick: (cb: (r: unknown) => void) => (ask = cb), chooseSignIn: vi.fn()
    }
    ;(window as unknown as { guisedesk: unknown }).guisedesk = bridge
    const w = mount(App)
    await flushPromises()
    ask({ id: 7, account: 'Work', provider: 'google', options: opts })
    await flushPromises()
    expect(w.findComponent(SignInPicker).exists()).toBe(true)
    expect(bridge.dialog).toHaveBeenLastCalledWith(true)
    await w.findAll('.row.idn')[0].trigger('click')
    expect(bridge.chooseSignIn).toHaveBeenCalledWith(7, { kind: 'identity', id: 'i1' })
    expect(w.findComponent(SignInPicker).exists()).toBe(false)
    expect(bridge.dialog).toHaveBeenLastCalledWith(false)
  })
})
