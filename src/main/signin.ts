// Sign-in pop-ups (Google, Apple, Microsoft, Facebook). Plain TS, no electron import.
import type { Account } from './accounts'
import { isSignIn } from './blocking'
import { sameService } from './links'

/** The pop-up may go to a sign-in provider, or back to the opener's own service (the redirect that finishes the login). */
export function signInHostAllowed(url: string, account: Account): boolean {
  if (url === 'about:blank') return true
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (isSignIn(url)) return true
  return (u.protocol === 'https:' || u.protocol === 'http:') && sameService(u.hostname.toLowerCase(), account)
}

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
