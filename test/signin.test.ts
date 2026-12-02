import { describe, expect, it } from 'vitest'
import { createRefuse, shouldCheckNav, signInHostAllowed, signInWindow, windowsToClose } from '../src/main/signin'
import type { Account } from '../src/main/accounts'

const acc = (serviceId: string, custom?: Account['custom']): Account => ({ id: 'a1', serviceId, label: 'x', colour: '#000000', order: 0, custom })

describe('signInHostAllowed', () => {
  it('allows provider hosts and the opener service hosts', () => {
    const wa = acc('whatsapp')
    for (const u of ['https://accounts.google.com/o/oauth2/auth', 'https://login.microsoftonline.com/common', 'https://www.facebook.com/dialog/oauth', 'https://web.whatsapp.com/done', 'about:blank'])
      expect(signInHostAllowed(u, wa), u).toBe(true)
    const c = acc('custom', { name: 'Wiki', url: 'https://wiki.example.com/', hosts: ['wiki.example.com'] })
    expect(signInHostAllowed('https://wiki.example.com/cb', c)).toBe(true)
  })
  it('refuses look-alikes and other hosts', () => {
    const wa = acc('whatsapp')
    for (const u of ['https://accounts.google.com.evil.io/', 'https://evil.io/accounts.google.com', 'http://accounts.google.com/', 'https://evilwhatsapp.com/', 'https://example.org/', 'file:///etc/passwd', 'javascript:alert(1)', 'nope'])
      expect(signInHostAllowed(u, wa), u).toBe(false)
  })
})

describe('signInWindow', () => {
  it('sets hardened webPreferences on the opener partition', () => {
    const w = signInWindow('persist:acc1')
    expect(w.action).toBe('allow')
    const wp = w.overrideBrowserWindowOptions.webPreferences as Record<string, unknown>
    expect(wp).toEqual({ partition: 'persist:acc1', sandbox: true, contextIsolation: true, nodeIntegration: false })
    expect(wp).not.toHaveProperty('preload')
    expect(wp).not.toHaveProperty('additionalArguments')
  })
})

describe('windowsToClose', () => {
  it('picks account and extension windows, never the main window', () => {
    const wins = [
      { id: 1, session: 'default' },
      { id: 2, session: 'acc' },
      { id: 3, session: 'ext' },
      { id: 4, session: 'other' }
    ]
    const r = windowsToClose(wins, 1, (s) => s === 'acc' || s === 'ext')
    expect(r.map((w) => w.id)).toEqual([2, 3])
    expect(windowsToClose(wins, 2, () => true).map((w) => w.id)).toEqual([1, 3, 4])
  })
})

describe('sign-in redirect allow-list (07)', () => {
  const wa = acc('whatsapp')
  it('allows the real Google, Microsoft and Apple redirect chains', () => {
    for (const u of [
      'https://accounts.google.co.id/ServiceLogin',
      'https://accounts.google.co.uk/signin',
      'https://accounts.google.de/signin',
      'https://accounts.youtube.com/accounts/SetSID',
      'https://myaccount.google.com/',
      'https://login.live.com/oauth20_authorize.srf',
      'https://account.live.com/x',
      'https://login.microsoft.com/common',
      'https://login.microsoftonline.com/common',
      'https://appleid.apple.com/auth',
      'https://idmsa.apple.com/appleauth'
    ])
      expect(signInHostAllowed(u, wa), u).toBe(true)
  })
  it('gstatic only for the top frame', () => {
    expect(signInHostAllowed('https://ssl.gstatic.com/a', wa, true)).toBe(true)
    expect(signInHostAllowed('https://www.gstatic.com/a', wa, true)).toBe(true)
    expect(signInHostAllowed('https://ssl.gstatic.com/a', wa, false)).toBe(false)
  })
  it('still refuses look-alikes', () => {
    for (const u of ['https://accounts.google.evil.io/', 'https://accounts.google.com.evil.io/', 'https://accounts.youtube.com.evil.io/', 'https://evilaccounts.youtube.com/', 'http://accounts.youtube.com/', 'https://login.live.com.evil.io/', 'https://idmsa.apple.com.evil.io/', 'https://myaccount.google.com.evil.io/', 'https://accounts.google.co.evil.io/', 'https://accounts.google.xyz/', 'https://accounts.google.top/'])
      expect(signInHostAllowed(u, wa), u).toBe(false)
  })
})

describe('createRefuse (07)', () => {
  it('opens the url and closes once, however often it is called', () => {
    const opened: string[] = []
    let closed = 0
    const refuse = createRefuse((u) => opened.push(u), () => closed++)
    refuse('https://evil.io/a')
    refuse('https://evil.io/a')
    refuse('https://evil.io/b')
    expect(opened).toEqual(['https://evil.io/a'])
    expect(closed).toBe(1)
  })
  it('does not open non-http urls but still closes', () => {
    const opened: string[] = []
    let closed = 0
    createRefuse((u) => opened.push(u), () => closed++)('file:///etc/passwd')
    expect(opened).toEqual([])
    expect(closed).toBe(1)
  })
})

describe('shouldCheckNav (07)', () => {
  it('ignores same-document and subframe navigations', () => {
    expect(shouldCheckNav({ isMainFrame: true, isSameDocument: false })).toBe(true)
    expect(shouldCheckNav({ isMainFrame: true, isSameDocument: true })).toBe(false)
    expect(shouldCheckNav({ isMainFrame: false, isSameDocument: false })).toBe(false)
  })
})
