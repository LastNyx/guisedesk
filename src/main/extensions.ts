// Chrome extensions (D49). Installed once from a Chrome Web Store link into <data>/extensions, then turned on per
// account (Account.extensions). electron-chrome-extensions adds the chrome.tabs / windows / action APIs Electron lacks.
// Plain TS, no electron import.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from './atomic'

export interface InstalledExtension {
  id: string
  name: string
  version: string
  path: string
}

/** A Chrome Web Store link (old or new store) or a bare 32-letter id, to the extension id; null when neither. */
export function parseExtensionId(input: string): string | null {
  const s = String(input ?? '').trim()
  if (/^[a-p]{32}$/.test(s)) return s
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.hostname !== 'chromewebstore.google.com' && u.hostname !== 'chrome.google.com') return null
  const m = /\/([a-p]{32})(?:\/|$)/.exec(u.pathname)
  return m ? m[1] : null
}

/** The extension ids an account has on, limited to installed ones. */
export function enabledFor(a: { extensions?: string[] }, installed: string[]): string[] {
  return (a.extensions ?? []).filter((id) => installed.includes(id))
}

/** Returns the new list with id turned on or off (no duplicates, stable order). */
export function toggled(list: string[] | undefined, id: string, on: boolean): string[] {
  const rest = (list ?? []).filter((x) => x !== id)
  return on ? [...rest, id] : rest
}

export const extensionsDir = (dataDir: string) => join(dataDir, 'extensions')

/** Numeric version compare: >0 when a is newer. */
export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0)
  return 0
}

/** Chrome Web Store update service URL for one extension (D56). */
export function updateCheckUrl(id: string, chromeVersion: string): string {
  return `https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=${encodeURIComponent(chromeVersion)}&acceptformat=crx2,crx3&x=${encodeURIComponent(`id=${id}&uc`)}`
}

/** The version in an update-check XML response (`<updatecheck ... version="1.2.3">`), or null. */
export function parseUpdateVersion(xml: string): string | null {
  const m = /<updatecheck\b[^>]*\bversion\s*=\s*["']([^"']+)["']/i.exec(String(xml ?? ''))
  return m && /^\d+(?:\.\d+)*$/.test(m[1]) ? m[1] : null
}

export interface ExtensionUpdate {
  id: string
  current: string
  version: string
}

/** Newer versions among the update-service answers, compared numerically. */
export function updatesFor(installed: InstalledExtension[], got: Record<string, string | null>): ExtensionUpdate[] {
  const out: ExtensionUpdate[] = []
  for (const x of installed) {
    const v = got[x.id]
    if (v && compareVersions(v.split('.').map(Number), x.version.split('.').map(Number)) > 0) out.push({ id: x.id, current: x.version, version: v })
  }
  return out
}

/** Checks every installed extension with the Chrome Web Store; the text fetcher is injected for tests. */
export async function checkExtensionUpdates(o: {
  installed: InstalledExtension[]
  chromeVersion: string
  fetchText: (url: string) => Promise<string>
}): Promise<ExtensionUpdate[]> {
  const got: Record<string, string | null> = {}
  await Promise.all(
    o.installed.map(async (x) => {
      try {
        got[x.id] = parseUpdateVersion(await o.fetchText(updateCheckUrl(x.id, o.chromeVersion)))
      } catch {
        got[x.id] = null
      }
    })
  )
  return updatesFor(o.installed, got)
}

const updateTimesFile = (dataDir: string) => join(dataDir, 'extension-updates.json')

/** Per-extension last-update dates (YYYY-MM-DD) for Settings > Extensions. */
export function loadUpdateTimes(dataDir: string): Record<string, string> {
  try {
    const v = JSON.parse(readFileSync(updateTimesFile(dataDir), 'utf8'))
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {}
  } catch {
    return {}
  }
}

export function saveUpdateTimes(dataDir: string, v: Record<string, string>): void {
  writeAtomic(updateTimesFile(dataDir), JSON.stringify(v, null, 2))
}

/** The newest complete unpacked copy (<dir>/<id>/<version>_0 with a manifest.json), or null. Read-only. */
export function findReadyCopy(extDir: string, id: string): string | null {
  const root = join(extDir, id)
  if (!existsSync(root)) return null
  let best: { path: string; v: number[] } | null = null
  for (const name of readdirSync(root)) {
    const path = join(root, name)
    const m = /^(\d+(?:\.\d+)*)_0$/.exec(name)
    if (!m || !existsSync(join(path, 'manifest.json'))) continue
    const v = m[1].split('.').map(Number)
    if (!best || compareVersions(v, best.v) > 0) best = { path, v }
  }
  return best?.path ?? null
}

/**
 * Removes leftovers of an interrupted install (temp uuid folders, version folders without a manifest) so the next
 * download can rename into place (ENOTEMPTY otherwise). Only the fetcher calls this, under its in-flight guard.
 */
export function cleanupLeftovers(extDir: string, id: string): void {
  const root = join(extDir, id)
  if (!existsSync(root)) return
  for (const name of readdirSync(root)) {
    const path = join(root, name)
    if (!/^\d+(?:\.\d+)*_0$/.test(name) || !existsSync(join(path, 'manifest.json'))) rmSync(path, { recursive: true, force: true })
  }
}

/** The url when it is http: or https:, else null: the only kind an extension may hand to the browser. */
export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

/** Extensions are loaded per session: the wanted set is the host's own list only (a sharer's list is merged into its host on load). */
export function wantedForPartition(
  a: { id: string; shareWith?: string },
  accounts: { id: string; shareWith?: string; extensions?: string[] }[],
  installed: string[]
): string[] {
  const host = partitionHost(a, accounts)
  return host ? enabledFor(host, installed) : []
}

/**
 * The account that owns a partition's extension list: the account named by the partition key when it is there and
 * not itself a sharer; when that host was removed (D36 keeps the partition), the first remaining member on it.
 */
export function partitionHost<T extends { id: string; shareWith?: string }>(a: { id: string; shareWith?: string }, accounts: T[]): T | undefined {
  const key = a.shareWith ?? a.id
  const named = accounts.find((x) => x.id === key)
  if (named) return named.shareWith ? undefined : named
  return accounts.find((x) => (x.shareWith ?? x.id) === key)
}

/**
 * Removing a host that has sharers: its extension list moves to the first remaining member, who becomes the host of
 * the kept partition. Null when nothing needs moving.
 */
export function handOverExtensions(
  accounts: { id: string; shareWith?: string; extensions?: string[] }[],
  removedId: string
): { id: string; extensions: string[] } | null {
  const gone = accounts.find((x) => x.id === removedId)
  if (!gone || gone.shareWith || !gone.extensions?.length) return null
  const next = accounts.find((x) => x.id !== removedId && x.shareWith === removedId)
  if (!next) return null
  const merged = [...gone.extensions]
  for (const id of next.extensions ?? []) if (!merged.includes(id)) merged.push(id)
  return { id: next.id, extensions: merged }
}

/** The last check before loadExtension: skips it when the extension was removed or loaded meanwhile. */
export async function loadWhenWanted<T>(
  path: string,
  d: { has(): boolean; removing(): boolean; installed(): boolean; load(path: string): Promise<T> }
): Promise<T | undefined> {
  if (d.has() || d.removing() || !d.installed()) return undefined
  return d.load(path)
}

/**
 * One-time migration: a sharer's own extension list moves into its host (union, host order first) and is cleared.
 * Returns the ids whose lists changed, or [] when nothing needs saving. A sharer whose host is missing keeps its list.
 */
export function mergeSharerExtensions<T extends { id: string; shareWith?: string; extensions?: string[] }>(accounts: T[]): { accounts: T[]; changed: string[] } {
  const changed = new Set<string>()
  const next = accounts.map((a) => ({ ...a }))
  for (const s of next) {
    if (!s.shareWith || !s.extensions) continue
    const host = next.find((x) => x.id === s.shareWith && !x.shareWith)
    if (!host) continue
    if (s.extensions.length) {
      const merged = [...(host.extensions ?? [])]
      for (const id of s.extensions) if (!merged.includes(id)) merged.push(id)
      if (merged.length !== (host.extensions ?? []).length) {
        host.extensions = merged
        changed.add(host.id)
      }
    }
    delete s.extensions
    changed.add(s.id)
  }
  return { accounts: next, changed: [...changed] }
}

/** The account a toggle may change: only a host (not a sharer) owns the setting; null otherwise or when unknown. */
export function toggleHost<T extends { id: string; shareWith?: string }>(accounts: T[], id: string): T | null {
  const a = accounts.find((x) => x.id === id)
  return a && partitionHost(a, accounts) === a ? a : null
}

/** Validates the accounts:extension call: app sender, string account id, 32-letter extension id, boolean on. */
export function parseToggle(fromApp: boolean, id: unknown, extId: unknown, on: unknown): { id: string; extId: string; on: boolean } | null {
  if (!fromApp || typeof id !== 'string' || typeof extId !== 'string' || !/^[a-p]{32}$/.test(extId) || typeof on !== 'boolean') return null
  return { id, extId, on }
}

/** Parsed manifest.json of an unpacked extension; {} when missing or unreadable. */
export function readManifest(path: string): Record<string, unknown> {
  try {
    const m = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8'))
    return m && typeof m === 'object' ? m : {}
  } catch {
    return {}
  }
}

export type ActionClick = { kind: 'popup'; popup: string } | { kind: 'onClicked' }

/**
 * What a toolbar click does for this manifest (D54): open action.default_popup when the manifest has one, else
 * dispatch onClicked. MV3 reads `action`, MV2 `browser_action`; a malformed or missing action means onClicked.
 */
export function actionClick(manifest: unknown): ActionClick {
  const m = (manifest && typeof manifest === 'object' ? manifest : {}) as {
    manifest_version?: unknown
    action?: { default_popup?: unknown }
    browser_action?: { default_popup?: unknown }
  }
  const action = m.manifest_version === 3 ? m.action : m.manifest_version === 2 ? m.browser_action : undefined
  const popup = action && typeof action === 'object' ? action.default_popup : undefined
  return typeof popup === 'string' && popup.trim() ? { kind: 'popup', popup: popup.trim() } : { kind: 'onClicked' }
}

/** Manifest name, resolving __MSG_key__ from _locales (default_locale, then en). */
export function manifestName(path: string): string {
  try {
    const m = readManifest(path)
    const raw = String(m.name ?? '')
    const key = /^__MSG_(.+)__$/.exec(raw)?.[1]
    if (!key) return raw
    for (const loc of [m.default_locale, 'en', 'en_US'].filter((x): x is string => typeof x === 'string' && !!x)) {
      try {
        const msgs = JSON.parse(readFileSync(join(path, '_locales', loc, 'messages.json'), 'utf8'))
        const hit = Object.entries(msgs).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1] as { message?: string } | undefined
        if (hit?.message) return hit.message
      } catch { /* next locale */ }
    }
    return key
  } catch {
    return ''
  }
}

/** Every installed extension (complete copies only), sorted by name. */
export function listInstalled(extDir: string): InstalledExtension[] {
  if (!existsSync(extDir)) return []
  const out: InstalledExtension[] = []
  for (const id of readdirSync(extDir)) {
    if (!/^[a-p]{32}$/.test(id)) continue
    const path = findReadyCopy(extDir, id)
    if (!path) continue
    out.push({ id, name: manifestName(path) || id, version: path.split('/').pop()!.replace(/_0$/, ''), path })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * One download per extension at a time, shared by every caller: concurrent callers wait for the same promise.
 * download(id, extDir) unpacks into <extDir>/<id>/<version>_0 and returns that path. `force` skips the installed
 * copy, for an update check that already knows a newer version exists (D56).
 */
export function createExtensionFetcher(extDir: string, download: (id: string, dir: string) => Promise<string>) {
  const inFlight = new Map<string, Promise<string>>()
  /** Ids being removed: no new download starts for them. */
  const removing = new Set<string>()
  const fetch = (id: string, force = false): Promise<string> => {
    if (removing.has(id)) return Promise.reject(new Error('Extension is being removed'))
    const ready = force || inFlight.has(id) ? null : findReadyCopy(extDir, id)
    if (ready) return Promise.resolve(ready)
    let p = inFlight.get(id)
    if (!p) {
      p = (async () => {
        cleanupLeftovers(extDir, id)
        return download(id, extDir)
      })().finally(() => inFlight.delete(id))
      inFlight.set(id, p)
    }
    return p
  }
  /** Resolves once no download of this id is running (success or failure). */
  fetch.idle = async (id: string): Promise<void> => {
    while (inFlight.has(id)) await inFlight.get(id)!.then(() => undefined, () => undefined)
  }
  fetch.removing = removing
  /** Waits for a running download of this id, at most `ms`; false (and a log line) when it did not finish in time. */
  fetch.settle = async (id: string, ms: number, log: (line: string) => void = () => {}): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<false>((r) => { timer = setTimeout(() => r(false), ms) })
    const ok = await Promise.race([fetch.idle(id).then(() => true as const), timeout])
    clearTimeout(timer)
    if (!ok) log(`extension ${id}: download still running after ${ms} ms, removing anyway`)
    return ok
  }
  return fetch
}
