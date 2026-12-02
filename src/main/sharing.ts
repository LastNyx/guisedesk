// Shared Meta login (D36). Plain TS, no electron: the renderer reads this too.
import { presetFor } from './presets'

interface Shareable {
  id: string
  serviceId: string
  label: string
  shareWith?: string
}

const isMeta = (serviceId: string) => presetFor(serviceId)?.family === 'meta'

/** Folder name under Partitions/ for this account: the host's id when it shares a login, else its own. */
export const partitionKey = (a: { id: string; shareWith?: string }): string => a.shareWith ?? a.id

/** The one place a session partition name is built. */
export const partitionOf = (a: { id: string; shareWith?: string }): string => `persist:${partitionKey(a)}`

/** Accounts a new account of this service may share a login with: other Meta services, and not themselves sharers. */
export function shareHosts<T extends Shareable>(serviceId: string, accounts: T[]): T[] {
  if (!isMeta(serviceId)) return []
  return accounts.filter((a) => isMeta(a.serviceId) && a.serviceId !== serviceId && !a.shareWith)
}

/** Threads starts as "Same as" the first Instagram account; everything else starts Separate. */
export function defaultShare(serviceId: string, accounts: Shareable[]): string | undefined {
  if (serviceId !== 'threads') return undefined
  return shareHosts(serviceId, accounts).find((a) => a.serviceId === 'instagram')?.id
}

/** Every account whose session is this account's partition (itself included). */
export const onPartition = <T extends { id: string; shareWith?: string }>(a: { id: string; shareWith?: string }, accounts: T[]): T[] =>
  accounts.filter((x) => partitionKey(x) === partitionKey(a))

/**
 * The account that owns a partition's settings (Google link, proxy, extensions): the account named by the partition
 * key when it is there and not itself a sharer; when that host was removed (D36 keeps the partition), the first
 * remaining member on it. Undefined when the account is not on a known partition.
 */
export function partitionHost<T extends { id: string; shareWith?: string }>(a: { id: string; shareWith?: string }, accounts: T[]): T | undefined {
  const key = partitionKey(a)
  const named = accounts.find((x) => x.id === key)
  if (named) return named.shareWith ? undefined : named
  return accounts.find((x) => partitionKey(x) === key)
}

/** Whether this account is the host of its partition (so it, and only it, may change the link, proxy and extensions). */
export const isPartitionHost = (a: { id: string; shareWith?: string }, accounts: { id: string; shareWith?: string }[]): boolean =>
  partitionHost(a, accounts)?.id === a.id

export interface HandOver {
  id: string
  extensions: string[]
  signIn?: Record<string, string | undefined>
  proxy?: string
}

/**
 * Removing a partition's host (named or stand-in) while members remain: the first remaining member becomes the host
 * and takes over its settings. Extensions are a union (host's first); sign-in links and proxy REPLACE the new host's
 * own (absent = cleared), so leftovers from before it was a sharer never start to apply. Null when no member remains.
 */
export function handOverHost(
  removedId: string,
  accounts: { id: string; shareWith?: string; extensions?: string[]; signIn?: Record<string, string | undefined>; proxy?: string }[]
): HandOver | null {
  const gone = accounts.find((x) => x.id === removedId)
  if (!gone || !isPartitionHost(gone, accounts)) return null
  const key = partitionKey(gone)
  // Same rule as partitionHost's fallback once `gone` is out of the list: the first remaining member on the partition.
  const next = accounts.find((x) => x.id !== removedId && partitionKey(x) === key)
  if (!next) return null
  const extensions = [...(gone.extensions ?? [])]
  for (const id of next.extensions ?? []) if (!extensions.includes(id)) extensions.push(id)
  const hasLink = !!gone.signIn && Object.keys(gone.signIn).length > 0
  return { id: next.id, extensions, ...(hasLink ? { signIn: { ...gone.signIn } } : {}), ...(gone.proxy ? { proxy: gone.proxy } : {}) }
}
