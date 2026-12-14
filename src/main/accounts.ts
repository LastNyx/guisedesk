import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic, type Fs } from './atomic'
import { PARTS, type Part } from '../preload/blur'
import { clampSplit } from './layout'
import { checkShare, validateNewAccount, type NewAccountInput } from './validate'
import type { ProxyCredential } from './proxy'
import type { HandOver } from './sharing'

export interface Account {
  id: string
  serviceId: string
  label: string
  colour: string
  order: number
  idlePolicy?: string
  muted?: boolean
  /** Blur media in the service view until hovered (D42, D43). */
  blurMedia?: boolean
  /** Smaller feed media on services whose preset has compactMedia; undefined counts as on (D88). */
  compactMedia?: boolean
  /** WhatsApp privacy blur parts (D48); a missing flag means on. */
  blurParts?: Partial<Record<Part, boolean>>
  /** Keep the text of messages deleted for everyone (WhatsApp only, D47b). */
  keepDeleted?: boolean
  /** Chrome extension ids turned on for this account (D49). */
  extensions?: string[]
  /** Chromium zoom level (D32); missing = 0 (100%). */
  zoom?: number
  /** Host account id whose session partition this account uses (D36). */
  shareWith?: string
  /** Linked sign-in identity per provider (D64). Stored on the host account; a sharer (shareWith) reads its host's. */
  signIn?: { google?: string }
  /** Proxy address for this account's partition (D63), without credentials: `socks5://host:1080`. */
  proxy?: string
  custom?: { name: string; url: string; hosts: string[]; icon?: string }
}

const file = (dir: string) => join(dir, 'accounts.json')

export function loadAccounts(dir: string): Account[] {
  try {
    const data = JSON.parse(readFileSync(file(dir), 'utf8'))
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

export function saveAccounts(dir: string, accounts: Account[], fs?: Fs): void {
  writeAtomic(file(dir), JSON.stringify(accounts, null, 2), fs)
}

export function orderedAccounts(accounts: Account[]): Account[] {
  return [...accounts].sort((a, b) => a.order - b.order)
}

/** Validates (throws Error with the message to show), trims, and appends. icon: cached favicon path for a custom site. */
export function addAccount(dir: string, input: NewAccountInput, icon?: string): Account {
  const v = validateNewAccount(input)
  if (!v.ok) throw new Error(v.error)
  const accounts = loadAccounts(dir)
  const bad = checkShare(v.value.serviceId, v.value.shareWith, accounts)
  if (bad) throw new Error(bad)
  const order = accounts.reduce((m, a) => Math.max(m, a.order + 1), 0)
  const { custom, ...rest } = v.value
  const account: Account = {
    id: randomBytes(8).toString('hex'),
    ...rest,
    ...(custom ? { custom: icon ? { ...custom, icon } : custom } : {}),
    order,
    idlePolicy: 'default',
    muted: false
  }
  saveAccounts(dir, [...accounts, account])
  return account
}

/** Selected account is remembered in settings.json (key selectedAccount). */
export function loadSelected(dir: string): string | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).selectedAccount
  } catch {
    return undefined
  }
}

export function saveSelected(dir: string, id: string): void {
  let settings: Record<string, unknown> = {}
  try {
    settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
  } catch {
    /* first write */
  }
  writeAtomic(join(dir, 'settings.json'), JSON.stringify({ ...settings, selectedAccount: id }, null, 2), undefined, 0o600)
}

/** Sets one account's muted flag (D19) and returns the saved list. */
export function setMuted(dir: string, id: string, muted: boolean): Account[] {
  const accounts = loadAccounts(dir).map((a) => (a.id === id ? { ...a, muted } : a))
  saveAccounts(dir, accounts)
  return accounts
}

/** Sets one account's blur-media flag (D42) and returns the saved list. */
export function setBlurMedia(dir: string, id: string, blurMedia: boolean): Account[] {
  const accounts = loadAccounts(dir).map((a) => (a.id === id ? { ...a, blurMedia } : a))
  saveAccounts(dir, accounts)
  return accounts
}

/** Sets one account's compact-media flag (D88) and returns the saved list. */
export function setCompactMedia(dir: string, id: string, compactMedia: boolean): Account[] {
  const accounts = loadAccounts(dir).map((a) => (a.id === id ? { ...a, compactMedia } : a))
  saveAccounts(dir, accounts)
  return accounts
}

/** Sets one WhatsApp blur part flag (D48) and returns the saved list. */
export function setBlurPart(dir: string, id: string, part: Part, on: boolean): Account[] {
  if (!PARTS.includes(part)) throw new Error('Unknown blur part')
  const accounts = loadAccounts(dir).map((a) => (a.id === id ? { ...a, blurParts: { ...a.blurParts, [part]: on } } : a))
  saveAccounts(dir, accounts)
  return accounts
}

/** Sets one account's keep-deleted-messages flag (D47b) and returns the saved list. */
export function setKeepDeleted(dir: string, id: string, keepDeleted: boolean): Account[] {
  const accounts = loadAccounts(dir).map((a) => (a.id === id ? { ...a, keepDeleted } : a))
  saveAccounts(dir, accounts)
  return accounts
}

/** Sets one account's Chrome extension list (D49) and returns the saved list. */
export function setExtensions(dir: string, id: string, extensions: string[]): Account[] {
  const accounts = loadAccounts(dir).map((a) => (a.id === id ? { ...a, extensions } : a))
  saveAccounts(dir, accounts)
  return accounts
}

/**
 * Removing a host (D36 keeps its partition): the new host takes the extensions, sign-in links and proxy, and the proxy
 * sign-in entry (keyed by the host's id) moves with it. Run after the old host is gone.
 */
export function applyHandOver(dir: string, h: HandOver, removedId: string): Account[] {
  const accounts = loadAccounts(dir).map((a) => {
    if (a.id !== h.id) return a
    // The new host's own link and proxy are replaced, not merged (absent = cleared).
    const { signIn: _s, proxy: _p, ...rest } = a
    return { ...rest, extensions: h.extensions, ...(h.signIn ? { signIn: h.signIn as Account['signIn'] } : {}), ...(h.proxy ? { proxy: h.proxy } : {}) }
  })
  saveAccounts(dir, accounts)
  const { creds, kept } = readProxyAuth(dir)
  const stale = !h.proxy && (h.id in creds || h.id in kept)
  if (removedId in creds || removedId in kept || stale) {
    // The new host's own sign-in is replaced by the removed host's (or dropped when it had none).
    delete creds[h.id]
    delete kept[h.id]
    if (removedId in creds) creds[h.id] = creds[removedId]
    else if (removedId in kept) kept[h.id] = kept[removedId]
    delete creds[removedId]
    delete kept[removedId]
    writeProxyAuth(dir, creds, kept)
  }
  return accounts
}

/** Sets or clears (null) one account's identity link for a provider; the caller validates with checkLink. */
export function setSignIn(dir: string, id: string, provider: string, identityId: string | null): Account[] {
  const accounts = loadAccounts(dir).map((a) => {
    if (a.id !== id) return a
    const { signIn, ...rest } = a
    const { [provider as 'google']: _old, ...others } = signIn ?? {}
    const next = identityId ? { ...others, [provider]: identityId } : others
    return Object.keys(next).length ? { ...rest, signIn: next } : rest
  })
  saveAccounts(dir, accounts)
  return accounts
}

/** Sets one account's proxy address (D63); undefined removes it (Direct). Returns the saved list. */
export function setAccountProxy(dir: string, id: string, proxy: string | undefined): Account[] {
  const accounts = loadAccounts(dir).map((a) => {
    if (a.id !== id) return a
    const { proxy: _old, ...rest } = a
    return proxy ? { ...rest, proxy } : rest
  })
  saveAccounts(dir, accounts)
  return accounts
}

/** How proxy passwords are protected at rest. Main installs Electron's safeStorage; tests inject a fake or none. */
export interface ProxyAuthCodec {
  available(): boolean
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}
let proxyCodec: ProxyAuthCodec | undefined
export function setProxyAuthCodec(c: ProxyAuthCodec | undefined): void {
  proxyCodec = c
}

const proxyAuthFile = (dir: string) => join(dir, 'proxy-auth.json')

/**
 * Proxy sign-in per partition (D63) in <data>/proxy-auth.json, mode 0600. The password is encrypted with the codec
 * when one is available (entry has enc: true); otherwise it is stored plain and a warning is logged (never the value).
 */
export function loadProxyAuth(dir: string): Record<string, ProxyCredential> {
  return readProxyAuth(dir).creds
}

/** Entries that could not be decrypted are returned in `kept` (verbatim) so a rewrite never drops them. */
function readProxyAuth(dir: string): { creds: Record<string, ProxyCredential>; kept: Record<string, unknown> } {
  const creds: Record<string, ProxyCredential> = {}
  const kept: Record<string, unknown> = {}
  try {
    const v = JSON.parse(readFileSync(proxyAuthFile(dir), 'utf8'))
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { creds, kept }
    for (const [key, x] of Object.entries(v as Record<string, unknown>)) {
      const c = x as { username?: unknown; password?: unknown; enc?: unknown } | null
      if (!c || typeof c.username !== 'string' || typeof c.password !== 'string') continue
      try {
        if (c.enc !== true) creds[key] = { username: c.username, password: c.password }
        else if (!proxyCodec) kept[key] = x
        else creds[key] = { username: c.username, password: proxyCodec.decrypt(Buffer.from(c.password, 'base64')) }
      } catch {
        // Other machine or keyring: not usable now, but kept as is (a later restore of the key may read it).
        kept[key] = x
        console.warn(`[guisedesk] proxy sign-in for "${key}" cannot be decrypted; keeping it unchanged`)
      }
    }
  } catch {
    /* missing or unreadable file */
  }
  return { creds, kept }
}

function writeProxyAuth(dir: string, all: Record<string, ProxyCredential>, kept: Record<string, unknown> = {}): void {
  const out: Record<string, unknown> = {}
  const encrypt = !!proxyCodec && proxyCodec.available()
  for (const [key, c] of Object.entries(all)) {
    out[key] = encrypt ? { username: c.username, password: proxyCodec!.encrypt(c.password).toString('base64'), enc: true } : { ...c }
  }
  for (const [key, x] of Object.entries(kept)) if (!(key in out)) out[key] = x
  if (!encrypt && Object.keys(all).length) console.warn('[guisedesk] secure storage is unavailable: proxy passwords are saved unencrypted (file mode 0600)')
  writeAtomic(proxyAuthFile(dir), JSON.stringify(out, null, 2), undefined, 0o600)
}

/** Saves or removes the proxy sign-in for one partition (D63). */
export function saveProxyAuth(dir: string, key: string, auth: ProxyCredential | undefined): void {
  const { creds: all, kept } = readProxyAuth(dir)
  if (auth) all[key] = auth
  else delete all[key]
  delete kept[key]
  writeProxyAuth(dir, all, kept)
}

/** Moves a proxyAuth entry that older versions kept in settings.json into proxy-auth.json. Safe to run on every start. */
export function migrateProxyAuth(dir: string): void {
  let settings: Record<string, unknown>
  try {
    settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
  } catch {
    return
  }
  if (!settings || typeof settings !== 'object' || !('proxyAuth' in settings)) return
  const old = settings.proxyAuth as Record<string, unknown> | null
  const { creds: all, kept } = readProxyAuth(dir)
  if (old && typeof old === 'object' && !Array.isArray(old)) {
    for (const [key, x] of Object.entries(old)) {
      const c = x as { username?: unknown; password?: unknown } | null
      if (c && typeof c.username === 'string' && typeof c.password === 'string' && !(key in all) && !(key in kept)) all[key] = { username: c.username, password: c.password }
    }
  }
  writeProxyAuth(dir, all, kept)
  delete settings.proxyAuth
  writeAtomic(join(dir, 'settings.json'), JSON.stringify(settings, null, 2), undefined, 0o600)
}

/** Global Do Not Disturb (D19) lives in settings.json (key dnd); off when missing. */
export function loadDnd(dir: string): boolean {
  try {
    return JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).dnd === true
  } catch {
    return false
  }
}

export function saveDnd(dir: string, dnd: boolean): void {
  let settings: Record<string, unknown> = {}
  try {
    settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
  } catch {
    /* first write */
  }
  writeAtomic(join(dir, 'settings.json'), JSON.stringify({ ...settings, dnd }, null, 2), undefined, 0o600)
}

/** Quiet outside work hours (D58) lives in settings.json key quietWorkHours; off when missing. */
export function loadQuietWorkHours(dir: string): boolean {
  try {
    return JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).quietWorkHours === true
  } catch {
    return false
  }
}

export function saveQuietWorkHours(dir: string, on: boolean): void {
  updateSettings(dir, { quietWorkHours: on })
}

/** Collapsed sidebar rail (D24) lives in settings.json key sidebarCollapsed; expanded when missing. */
export function loadSidebarCollapsed(dir: string): boolean {
  try {
    return JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).sidebarCollapsed === true
  } catch {
    return false
  }
}

/** Sidebar width and hidden state (D52) in settings.json: sidebarWidth (px), sidebarHidden. */
export function loadSidebarLayout(dir: string): { width: number; hidden: boolean } {
  try {
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
    return { width: typeof s.sidebarWidth === 'number' ? s.sidebarWidth : 232, hidden: s.sidebarHidden === true }
  } catch {
    return { width: 232, hidden: false }
  }
}

export function saveSidebarLayout(dir: string, v: { width: number; hidden: boolean }): void {
  updateSettings(dir, { sidebarWidth: v.width, sidebarHidden: v.hidden })
}

export function saveSidebarCollapsed(dir: string, sidebarCollapsed: boolean): void {
  let settings: Record<string, unknown> = {}
  try {
    settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
  } catch {
    /* first write */
  }
  writeAtomic(join(dir, 'settings.json'), JSON.stringify({ ...settings, sidebarCollapsed }, null, 2), undefined, 0o600)
}

/** Split view (D62) in settings.json key split: the two account ids and the divider ratio. */
export interface SplitState {
  a: string
  b: string
  ratio: number
}

export function loadSplit(dir: string): SplitState | undefined {
  try {
    const v = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).split
    if (!v || typeof v.a !== 'string' || typeof v.b !== 'string' || !v.a || !v.b || v.a === v.b) return undefined
    return { a: v.a, b: v.b, ratio: clampSplit(v.ratio) }
  } catch {
    return undefined
  }
}

export function saveSplit(dir: string, split: SplitState | undefined): void {
  updateSettings(dir, { split })
}

/** Idle lock minutes (D15, D17) in settings.json key idleLock: 5, 10, 30 or 'manual'; 10 when missing or invalid. */
export function loadIdleMinutes(dir: string): 5 | 10 | 30 | 'manual' {
  try {
    const v = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).idleLock
    return v === 5 || v === 10 || v === 30 || v === 'manual' ? v : 10
  } catch {
    return 10
  }
}

import { normalizeSchedule, type LockSchedule } from './schedule'

/** Lock schedule (D51) in settings.json key lockSchedule; off with defaults when missing. */
export function loadSchedule(dir: string): LockSchedule {
  try {
    return normalizeSchedule(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).lockSchedule)
  } catch {
    return normalizeSchedule(undefined)
  }
}

export function saveSchedule(dir: string, s: LockSchedule): void {
  updateSettings(dir, { lockSchedule: s })
}

export function saveIdleMinutes(dir: string, minutes: 5 | 10 | 30 | 'manual'): void {
  updateSettings(dir, { idleLock: minutes })
}

function updateSettings(dir: string, patch: Record<string, unknown>): void {
  let settings: Record<string, unknown> = {}
  try {
    settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
  } catch {
    /* first write */
  }
  writeAtomic(join(dir, 'settings.json'), JSON.stringify({ ...settings, ...patch }, null, 2), undefined, 0o600)
}

/** Services switched off in Settings (D6), in settings.json key disabledServices. Accounts and sessions stay. */
export function loadDisabled(dir: string): string[] {
  try {
    const v = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).disabledServices
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function setServiceEnabled(dir: string, serviceId: string, enabled: boolean): string[] {
  const off = loadDisabled(dir).filter((s) => s !== serviceId)
  if (!enabled) off.push(serviceId)
  updateSettings(dir, { disabledServices: off })
  return off
}

export const IDLE_POLICIES = ['default', 'always', '10', '30', '60']

/** Sets one account's hibernation override (D7); throws on a value outside IDLE_POLICIES. */
export function setIdlePolicy(dir: string, id: string, policy: string): Account[] {
  if (!IDLE_POLICIES.includes(policy)) throw new Error('Unknown sleep setting')
  const accounts = loadAccounts(dir).map((a) => (a.id === id ? { ...a, idlePolicy: policy } : a))
  saveAccounts(dir, accounts)
  return accounts
}

/** Drag reorder (D28): rewrites order 0..n-1 by the listed ids; unlisted accounts follow in their old order. Throws on an unknown or duplicate id. */
export function reorderAccounts(dir: string, ids: string[]): Account[] {
  const all = orderedAccounts(loadAccounts(dir))
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate account id')
  if (ids.some((id) => !all.some((a) => a.id === id))) throw new Error('Unknown account id')
  const listed = ids.map((id) => all.find((a) => a.id === id)!)
  const accounts = [...listed, ...all.filter((a) => !ids.includes(a.id))].map((a, order) => ({ ...a, order }))
  saveAccounts(dir, accounts)
  return accounts
}

/** Sets one account's zoom level (D32); 0 removes the key. Returns the saved list. */
export function setZoom(dir: string, id: string, level: number): Account[] {
  const accounts = loadAccounts(dir).map((a) => {
    if (a.id !== id) return a
    const { zoom: _old, ...rest } = a
    return level === 0 ? rest : { ...rest, zoom: level }
  })
  saveAccounts(dir, accounts)
  return accounts
}
