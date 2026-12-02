// Sign-in pop-ups (Google, Apple, Microsoft, Facebook). Plain TS, no electron import.
import type { Account } from './accounts'
import { isSignIn } from './blocking'
import { sameService } from './links'
import { EXTRA_REDIRECT_HOSTS, PROVIDERS } from './providers'
import { isPartitionHost, partitionHost } from './sharing'
import { NO_LINK } from './validate'

/** Redirect allow-list per provider (separate from the pop-up trigger list in blocking.ts): https only, exact hosts. */
export function providerRedirectAllowed(url: string, topFrame: boolean): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  const h = u.hostname.toLowerCase()
  if (EXTRA_REDIRECT_HOSTS.includes(h)) return true
  return Object.values(PROVIDERS).some((p) => p.redirectHosts.includes(h) || (topFrame && p.topFrameHosts.includes(h)) || !!p.redirectPattern?.test(h))
}

/** The pop-up may go to a sign-in provider (and its redirect hosts), or back to the opener's own service (the redirect that finishes the login). */
export function signInHostAllowed(url: string, account: Account, topFrame = true): boolean {
  if (url === 'about:blank') return true
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (isSignIn(url) || providerRedirectAllowed(url, topFrame)) return true
  return (u.protocol === 'https:' || u.protocol === 'http:') && sameService(u.hostname.toLowerCase(), account)
}

/** Refusal of a pop-up navigation: the url opens in the browser and the pop-up closes, once however often it is called. */
export function createRefuse(open: (url: string) => void, close: () => void): (url: string) => void {
  let done = false
  return (url) => {
    if (done) return
    done = true
    if (/^https?:\/\//i.test(url)) open(url)
    close()
  }
}

/** did-start-navigation worth checking: a new document in the main frame. */
export const shouldCheckNav = (d: { isMainFrame: boolean; isSameDocument?: boolean }): boolean => d.isMainFrame && !d.isSameDocument

/**
 * Window options for a sign-in pop-up: explicit locked-down webPreferences, no preload, and the opener's partition so
 * window.opener keeps working and the login lands in the same session.
 */
export function signInWindow(partition: string, hold = false) {
  return {
    action: 'allow' as const,
    overrideBrowserWindowOptions: {
      width: 500,
      height: 680,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      ...(hold ? { show: false } : {}),
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false }
    }
  }
}

/** On lock: every window except the main one whose session is an account or extension session. */
export function windowsToClose<W extends { id: number; session: unknown }>(wins: W[], mainId: number, isAccountSession: (s: W['session']) => boolean): W[] {
  return wins.filter((w) => w.id !== mainId && isAccountSession(w.session))
}

type LinkRow = { id: string; shareWith?: string; signIn?: Record<string, string | undefined> }

/** Picker or straight open (D67): only an account with no link for the provider is asked. A sharer (D36) follows its host; 'none' = never ask. */
export function signInTarget(accounts: LinkRow[], accountId: string, provider: string): { action: 'picker' | 'open'; hostId: string } {
  const a = accounts.find((x) => x.id === accountId)
  if (!a) return { action: 'open', hostId: accountId }
  const host = partitionHost(a, accounts) ?? a
  return { action: host.signIn?.[provider] ? 'open' : 'picker', hostId: host.id }
}

export interface PickerOption {
  id: string
  label: string
  state: 'signed-in' | 'signed-out'
  /** D73: the identity's other linked accounts use a different proxy than this one. */
  proxyDiffers: boolean
}

/** The picker's saved identities for a provider, each flagged when its other linked accounts have another proxy (D73). */
export function pickerOptions(
  accounts: LinkRow[],
  identities: { id: string; provider: string; label: string; state: 'signed-in' | 'signed-out' }[],
  hostId: string,
  provider: string,
  proxyOf: (a: never) => string | undefined
): PickerOption[] {
  const me = accounts.find((a) => a.id === hostId)
  const mine = me ? proxyOf(me as never) || '' : ''
  return identities
    .filter((i) => i.provider === provider)
    .map((i) => {
      const others = accounts.filter((a) => a.id !== hostId && isPartitionHost(a, accounts) && a.signIn?.[provider] === i.id)
      return { id: i.id, label: i.label, state: i.state, proxyDiffers: others.some((a) => (proxyOf(a as never) || '') !== mine) }
    })
}

export type PickOutcome = 'load' | 'none' | 'close' | 'failed'

/**
 * Applies the renderer's answer to a held pop-up's picker (D67). The link is independent of the pop-up window: it is
 * saved even when the page already closed the window. The result tells the caller what to do with the window, if it is still there.
 */
export async function resolvePick(
  held: { hostId: string; provider: string },
  choice: unknown,
  d: { idOk: (v: unknown) => v is string; link: (hostId: string, provider: string, identityId: string) => Promise<void>; create: (provider: string) => Promise<string>; log?: (line: string) => void }
): Promise<PickOutcome> {
  const c = choice as { kind?: unknown; id?: unknown } | null
  if (!c || typeof c !== 'object') return 'close'
  try {
    if (c.kind === 'identity' && d.idOk(c.id)) await d.link(held.hostId, held.provider, c.id)
    else if (c.kind === 'new') await d.link(held.hostId, held.provider, await d.create(held.provider))
    else if (c.kind === 'none') {
      await d.link(held.hostId, held.provider, NO_LINK)
      return 'none'
    } else return 'close'
  } catch (err) {
    d.log?.(`sign-in choice failed: ${String((err as Error)?.message ?? err)}`)
    return 'failed'
  }
  return 'load'
}
