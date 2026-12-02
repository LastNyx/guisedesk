// Sign-in provider registry (data only; no electron). Plain TS so validate.ts and the renderer can read it.

export interface Provider {
  id: string
  name: string
  enabled: boolean
  /** Cookies of this domain and its subdomains belong to the provider (never look-alikes). */
  cookieDomain: string
  signInHosts: string[]
  /** Cookie names that mean "logged in"; a provider sign-out overwrites these with expired ones. */
  loginCookie: RegExp
}

/** Data, not code: Microsoft and Apple are one entry each later. Facebook/Meta is never a provider (D69). */
export const PROVIDERS: Record<string, Provider> = {
  google: {
    id: 'google',
    name: 'Google',
    enabled: true,
    cookieDomain: 'google.com',
    signInHosts: ['accounts.google.com'],
    loginCookie: /^(SID|__Secure-[0-9]*PSID)$/
  }
  // microsoft: { cookieDomain: 'live.com' + 'microsoftonline.com', signInHosts: ['login.live.com', 'login.microsoftonline.com'] }
  // apple: { signInHosts: ['appleid.apple.com'] }
}

export const providerOf = (id: string): Provider | undefined => (Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? PROVIDERS[id] : undefined)

export function isProviderCookie(provider: string, domain: string | undefined): boolean {
  const p = providerOf(provider)
  if (!p) return false
  const d = (domain ?? '').replace(/^\./, '').toLowerCase()
  return d === p.cookieDomain || d.endsWith('.' + p.cookieDomain)
}

/** google.com and its subdomains (accounts.google.com); never look-alikes such as google.com.evil.io. */
export const isGoogleCookie = (domain: string | undefined): boolean => isProviderCookie('google', domain)
