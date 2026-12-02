// Sign-in provider registry (data only; no electron). Plain TS so validate.ts and the renderer can read it.

export interface Provider {
  id: string
  name: string
  enabled: boolean
  /** Cookies of this domain and its subdomains belong to the provider (never look-alikes). */
  cookieDomain: string
  signInHosts: string[]
  /** Hosts a sign-in pop-up may be redirected through (exact, https). Separate from the pop-up trigger list. */
  redirectHosts: string[]
  /** Same, but only in the top frame. */
  topFrameHosts: string[]
  /** Extra redirect host pattern (country domains). */
  redirectPattern?: RegExp
  /** Cookie names that mean "logged in"; a provider sign-out overwrites these with expired ones. */
  loginCookie: RegExp
}

/** Redirect hosts of providers not (yet) in PROVIDERS: Microsoft and Apple sign-in. */
export const EXTRA_REDIRECT_HOSTS: string[] = ['login.live.com', 'account.live.com', 'login.microsoft.com', 'login.microsoftonline.com', 'appleid.apple.com', 'idmsa.apple.com']

/** Data, not code: Microsoft and Apple are one entry each later. Facebook/Meta is never a provider (D69). */
export const PROVIDERS: Record<string, Provider> = {
  google: {
    id: 'google',
    name: 'Google',
    enabled: true,
    cookieDomain: 'google.com',
    signInHosts: ['accounts.google.com'],
    redirectHosts: ['accounts.google.com', 'accounts.youtube.com', 'myaccount.google.com'],
    topFrameHosts: ['ssl.gstatic.com', 'www.gstatic.com'],
    redirectPattern: /^accounts\.google\.(?:com|[a-z]{2}|com?\.[a-z]{2})$/,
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

/** The provider whose sign-in page this pop-up url is (exact https host), if any. */
export function providerForSignInUrl(url: string): string | undefined {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:') return undefined
  const h = u.hostname.toLowerCase()
  return Object.values(PROVIDERS).find((p) => p.enabled && p.signInHosts.includes(h))?.id
}
