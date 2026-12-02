// Sign-in pop-ups (Google, Apple, Microsoft, Facebook). Plain TS, no electron import.
import type { Account } from './accounts'
import { isSignIn } from './blocking'
import { sameService } from './links'
import { EXTRA_REDIRECT_HOSTS, PROVIDERS } from './providers'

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
export function signInWindow(partition: string) {
  return {
    action: 'allow' as const,
    overrideBrowserWindowOptions: {
      width: 500,
      height: 680,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false }
    }
  }
}

/** On lock: every window except the main one whose session is an account or extension session. */
export function windowsToClose<W extends { id: number; session: unknown }>(wins: W[], mainId: number, isAccountSession: (s: W['session']) => boolean): W[] {
  return wins.filter((w) => w.id !== mainId && isAccountSession(w.session))
}
