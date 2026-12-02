import { describe, expect, it } from 'vitest'
import { signInHostAllowed, signInWindow, windowsToClose } from '../src/main/signin'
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
