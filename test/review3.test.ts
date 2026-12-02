// Ticket 09: batch-3 review fixes.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadProxyAuth, saveProxyAuth, setProxyAuthCodec } from '../src/main/accounts'
import { decryptBackup, encryptBackup } from '../src/main/backup'
import { loadWhenWanted, toggleHost, wantedForPartition } from '../src/main/extensions'
import { credentialForAccount, proxyAccountFor } from '../src/main/proxy'
import { handOverHost } from '../src/main/sharing'
const handOverExtensions = (a: Parameters<typeof handOverHost>[1], id: string) => {
  const r = handOverHost(id, a)
  return r && r.extensions.length ? { id: r.id, extensions: r.extensions } : null
}

const tmp = () => mkdtempSync(join(tmpdir(), 'gd-fix09-'))
const EXT = 'a'.repeat(32)
const EXT2 = 'b'.repeat(32)

describe('proxyAccountFor: which account a login challenge belongs to (1)', () => {
  const s1 = { name: 's1' }
  const s2 = { name: 's2' }
  const views = [{ id: 'h', session: s1 }, { id: 'sh', session: s1 }, { id: 'o', session: s2 }]
  const owner = new Map([[10, { id: 'h' }], [11, { id: 'o' }]])
  it('main view: the owner map wins', () => expect(proxyAccountFor(11, s2, owner, views)).toBe('o'))
  it('pop-up on the same session: the account whose session it is', () => expect(proxyAccountFor(99, s2, owner, views)).toBe('o'))
  it('sharer view maps to its own id, credentials follow the host', () => {
    const own = new Map([[12, { id: 'sh' }]])
    expect(proxyAccountFor(12, s1, own, views)).toBe('sh')
    const accounts = [{ id: 'h', proxy: 'http://p.local:8080' }, { id: 'sh', shareWith: 'h' }]
    const auth = { h: { username: 'u', password: 'p' } }
    expect(credentialForAccount(accounts as never, auth, 'sh', 'p.local', 8080)).toEqual(auth.h)
  })
  it('unknown session gives none', () => expect(proxyAccountFor(99, { name: 'x' }, owner, views)).toBeUndefined())
  it('no webContents gives none', () => expect(proxyAccountFor(undefined, undefined, owner, views)).toBeUndefined())
})

describe('backup header caps (2)', () => {
  const enc = () => Buffer.from(encryptBackup('longenough', Buffer.from('hi'), { N: 1024, r: 8, p: 1 }))
  const at = 9 + 1 + 16
  it('rejects N above 2^18, r above 8, p above 4', () => {
    const a = enc(); a.writeUInt32BE(1 << 19, at)
    expect(() => decryptBackup('longenough', a)).toThrow(/not a GuiseDesk backup/)
    const b = enc(); b.writeUInt32BE(16, at + 4)
    expect(() => decryptBackup('longenough', b)).toThrow(/not a GuiseDesk backup/)
    const c = enc(); c.writeUInt32BE(5, at + 8)
    expect(() => decryptBackup('longenough', c)).toThrow(/not a GuiseDesk backup/)
  })
  it('still reads a file within the caps', () => {
    expect(decryptBackup('longenough', enc())).toEqual(Buffer.from('hi'))
  })
})

describe('proxy-auth keeps undecryptable entries (3)', () => {
  it('rewrites them verbatim and logs the key, never the value', () => {
    const dir = tmp()
    const file = join(dir, 'proxy-auth.json')
    const bad = { username: 'bob', password: 'Z2FyYmFnZQ==', enc: true }
    writeFileSync(file, JSON.stringify({ old: bad }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setProxyAuthCodec({
      available: () => true,
      encrypt: (s) => Buffer.from([...Buffer.from(s)].reverse()),
      decrypt: (b) => { if (b.toString() === 'garbage') throw new Error('nope'); return Buffer.from([...b].reverse()).toString() }
    })
    try {
      expect(loadProxyAuth(dir)).toEqual({})
      saveProxyAuth(dir, 'w1', { username: 'ann', password: 'secret' })
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      expect(raw.old).toEqual(bad)
      expect(loadProxyAuth(dir)).toEqual({ w1: { username: 'ann', password: 'secret' } })
      const logged = JSON.stringify(warn.mock.calls)
      expect(logged).toContain('old')
      expect(logged).not.toContain('Z2FyYmFnZQ')
      expect(logged).not.toContain('secret')
      saveProxyAuth(dir, 'old', undefined)
      expect(JSON.parse(readFileSync(file, 'utf8')).old).toBeUndefined()
    } finally {
      setProxyAuthCodec(undefined)
      warn.mockRestore()
    }
    expect(existsSync(file)).toBe(true)
  })
})

describe('removing a host with sharers hands its extensions on (4)', () => {
  const accounts = [
    { id: 'h', extensions: [EXT] },
    { id: 's1', shareWith: 'h' },
    { id: 's2', shareWith: 'h', extensions: [EXT2] }
  ]
  it('the first remaining member gets the list (union), host order first', () => {
    expect(handOverExtensions(accounts, 'h')).toEqual({ id: 's1', extensions: [EXT] })
    const two = [accounts[0], accounts[2], accounts[1]]
    expect(handOverExtensions(two, 'h')).toEqual({ id: 's2', extensions: [EXT, EXT2] })
  })
  it('nothing to hand over for a sharer, a lone host or an empty list', () => {
    expect(handOverExtensions(accounts, 's1')).toBeNull()
    expect(handOverExtensions([accounts[0]], 'h')).toBeNull()
    expect(handOverExtensions([{ id: 'h' }, { id: 's', shareWith: 'h' }], 'h')).toBeNull()
  })
  it('after removal the first member is the host: wanted set and toggle follow it', () => {
    const after = [{ id: 's1', shareWith: 'h', extensions: [EXT] }, { id: 's2', shareWith: 'h' }]
    expect(wantedForPartition(after[1], after, [EXT])).toEqual([EXT])
    expect(wantedForPartition(after[0], after, [EXT])).toEqual([EXT])
    expect(toggleHost(after, 's1')?.id).toBe('s1')
    expect(toggleHost(after, 's2')).toBeNull()
  })
  it('a normal sharer still has no say while its host exists', () => {
    expect(wantedForPartition(accounts[1], accounts, [EXT, EXT2])).toEqual([EXT])
    expect(toggleHost(accounts, 's1')).toBeNull()
  })
})

describe('loadWhenWanted re-checks before loading (5)', () => {
  const mk = (o: { has?: boolean; removing?: boolean; installed?: boolean }) => ({
    has: () => !!o.has, removing: () => !!o.removing, installed: () => o.installed !== false, load: vi.fn(async () => 'loaded')
  })
  it('loads when still wanted', async () => {
    const d = mk({})
    await loadWhenWanted('/p', d)
    expect(d.load).toHaveBeenCalledWith('/p')
  })
  it('skips when removed, being removed or already loaded', async () => {
    for (const o of [{ removing: true }, { installed: false }, { has: true }]) {
      const d = mk(o)
      await loadWhenWanted('/p', d)
      expect(d.load).not.toHaveBeenCalled()
    }
  })
})
