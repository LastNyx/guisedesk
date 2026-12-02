// @vitest-environment jsdom
// Ticket 05: backup and proxy fixes from the PR #3 review (D77).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { loadProxyAuth, migrateProxyAuth, saveProxyAuth, setProxyAuthCodec } from '../src/main/accounts'
import {
  allowedRestorePath, applyPendingRestore, buildBackupArchive, decryptBackup, DEFAULT_BACKUP_SCRYPT, encryptBackup,
  inflateArchive, PENDING_ARCHIVE, PENDING_MARKER, packArchive, prepareRestore, readArchiveManifest, unpackArchive
} from '../src/main/backup'
import { credentialForAccount } from '../src/main/proxy'
import BackupDialog from '../src/renderer/src/BackupDialog.vue'

const PARAMS = { N: 1024, r: 8, p: 1 }
const PW = 'longenough'
const tmp = () => mkdtempSync(join(tmpdir(), 'gd-fix05-'))
const mode = (p: string) => statSync(p).mode & 0o777

const base = {
  app: 'guisedesk', format: 1, created: '2026-11-27T12:00:00.000Z', version: '0.1.19', includeLogins: false,
  accounts: 1, settings: false, lock: false, extensions: [] as string[], files: 0, bytes: 0
}
const mEntry = (m: object) => ({ path: 'manifest.json', data: Buffer.from(JSON.stringify(m)) })

function seed(dir: string) {
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify([
    { id: 'a1', serviceId: 'x', label: 'A', colour: '#fff', order: 0, signIn: { google: 'idA' } },
    { id: 'a2', serviceId: 'x', label: 'B', colour: '#fff', order: 1, signIn: { google: 'gone' } },
    { id: 'a3', serviceId: 'x', label: 'C', colour: '#fff', order: 2, signIn: { google: 'none' } }
  ]))
  writeFileSync(join(dir, 'identities.json'), JSON.stringify([{ id: 'idA', provider: 'google', label: 'Google 1', state: 'signed-in', createdAt: 1 }]))
  for (const p of ['idp-idA/Cookies', 'a1/Cookies', 'a1/Cache/data_0', 'a1/Code Cache/js/x', 'a1/GPUCache/x', 'a1/DawnCache/x',
    'a1/Service Worker/CacheStorage/x', 'a1/Service Worker/ScriptCache/x', 'a1/Service Worker/Database/db', 'a1/blob_storage/x']) {
    const f = join(dir, 'Partitions', ...p.split('/'))
    mkdirSync(join(f, '..'), { recursive: true })
    writeFileSync(f, 'x')
  }
}
const pathsOf = (bytes: Buffer) => unpackArchive(require('node:zlib').inflateSync(decryptBackup(PW, bytes))).map((e) => e.path)

describe('backup hardening (05)', () => {
  it('rejects extension ids that are not 32 letters a-p', () => {
    const ok = { ...base, extensions: ['a'.repeat(32)] }
    expect(readArchiveManifest([mEntry(ok)]).extensions).toEqual(['a'.repeat(32)])
    for (const bad of ['../../evil', 'a'.repeat(31), 'q'.repeat(32), 'A'.repeat(32), 'a'.repeat(32) + '/x']) {
      expect(() => readArchiveManifest([mEntry({ ...base, extensions: [bad] })])).toThrow(/manifest/)
    }
  })

  it('new backups use scrypt N=2^17; the header params are read back; old N=2^14 files still open', () => {
    expect(DEFAULT_BACKUP_SCRYPT).toEqual({ N: 131072, r: 8, p: 1 })
    const enc = encryptBackup(PW, Buffer.from('hi'))
    const at = 9 + 1 + 16
    expect(enc.readUInt32BE(at)).toBe(1 << 17)
    expect(decryptBackup(PW, enc)).toEqual(Buffer.from('hi'))
    const old = encryptBackup(PW, Buffer.from('old'), { N: 16384, r: 8, p: 1 })
    expect(decryptBackup(PW, old)).toEqual(Buffer.from('old'))
  })

  it('refuses crafted header params above the cap', () => {
    const enc = Buffer.from(encryptBackup(PW, Buffer.from('hi'), PARAMS))
    enc.writeUInt32BE(1 << 21, 9 + 1 + 16)
    expect(() => decryptBackup(PW, enc)).toThrow(/not a GuiseDesk backup/)
    const big = Buffer.from(encryptBackup(PW, Buffer.from('hi'), PARAMS))
    big.writeUInt32BE(1 << 20, 9 + 1 + 16)
    big.writeUInt32BE(32, 9 + 1 + 16 + 4)
    expect(() => decryptBackup(PW, big)).toThrow(/not a GuiseDesk backup/)
  })

  it('leaves cache folders out of the logins export', () => {
    const dir = tmp()
    seed(dir)
    const made = buildBackupArchive({ dataDir: dir, includeLogins: true, password: PW, version: '1', params: PARAMS })
    const paths = pathsOf(made.bytes)
    expect(paths).toContain('Partitions/a1/Cookies')
    expect(paths).toContain('Partitions/idp-idA/Cookies')
    expect(paths).toContain('Partitions/a1/Service Worker/Database/db')
    expect(paths.filter((p) => /Cache|blob_storage/.test(p))).toEqual([])
  })

  it('refuses a logins export above the size cap with a clear message', () => {
    const dir = tmp()
    seed(dir)
    expect(() => buildBackupArchive({ dataDir: dir, includeLogins: true, password: PW, version: '1', params: PARAMS, maxLoginBytes: 1 }))
      .toThrow(/too large.*without logins/i)
    expect(() => buildBackupArchive({ dataDir: dir, includeLogins: false, password: PW, version: '1', params: PARAMS, maxLoginBytes: 1 })).not.toThrow()
  })

  it('inflates with an output limit', () => {
    const z = deflateSync(Buffer.alloc(10_000))
    expect(inflateArchive(z, 20_000).length).toBe(10_000)
    expect(() => inflateArchive(z, 100)).toThrow(/too large/)
  })
})

describe('identities in the backup (D77)', () => {
  it('identities.json is always included; identity stores only with logins', () => {
    const dir = tmp()
    seed(dir)
    const without = pathsOf(buildBackupArchive({ dataDir: dir, includeLogins: false, password: PW, version: '1', params: PARAMS }).bytes)
    expect(without).toContain('identities.json')
    expect(without.some((p) => p.startsWith('Partitions/'))).toBe(false)
    expect(allowedRestorePath('identities.json')).toBe(true)
    expect(allowedRestorePath('proxy-auth.json')).toBe(false)
  })

  it('restore drops links to missing identities, keeps the rest, wipes Partitions and inbox, writes 0600', () => {
    const src = tmp()
    seed(src)
    writeFileSync(join(src, 'settings.json'), JSON.stringify({ a: 1 }))
    const made = buildBackupArchive({ dataDir: src, includeLogins: false, password: PW, version: '1', params: PARAMS })
    const file = join(src, 'b.gdbackup')
    writeFileSync(file, made.bytes)
    const dst = tmp()
    writeFileSync(join(dst, 'inbox.json'), '{"v":1,"items":[{"x":1}]}')
    mkdirSync(join(dst, 'Partitions', 'old'), { recursive: true })
    prepareRestore({ dataDir: dst, file, password: PW })
    applyPendingRestore(dst)
    const accs = JSON.parse(readFileSync(join(dst, 'accounts.json'), 'utf8'))
    expect(accs[0].signIn).toEqual({ google: 'idA' })
    expect('signIn' in accs[1]).toBe(false)
    expect(accs[2].signIn).toEqual({ google: 'none' })
    expect(JSON.parse(readFileSync(join(dst, 'identities.json'), 'utf8'))[0].state).toBe('signed-out')
    expect(existsSync(join(dst, 'inbox.json'))).toBe(false)
    expect(existsSync(join(dst, 'Partitions', 'old'))).toBe(false)
    expect(mode(join(dst, 'settings.json'))).toBe(0o600)
    expect(mode(join(dst, 'identities.json'))).toBe(0o600)
    expect(existsSync(join(dst, PENDING_MARKER)) || existsSync(join(dst, PENDING_ARCHIVE))).toBe(false)
  })

  it('with logins the identity state is kept', () => {
    const src = tmp()
    seed(src)
    const file = join(src, 'b.gdbackup')
    writeFileSync(file, buildBackupArchive({ dataDir: src, includeLogins: true, password: PW, version: '1', params: PARAMS }).bytes)
    const dst = tmp()
    prepareRestore({ dataDir: dst, file, password: PW })
    applyPendingRestore(dst)
    expect(JSON.parse(readFileSync(join(dst, 'identities.json'), 'utf8'))[0].state).toBe('signed-in')
  })
})

describe('proxy credentials file (05)', () => {
  it('migrates settings.proxyAuth into proxy-auth.json (0600) and removes it from settings', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ dnd: true, proxyAuth: { w1: { username: 'ann', password: 'secret' } } }))
    migrateProxyAuth(dir)
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({ dnd: true })
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).not.toContain('secret')
    expect(mode(join(dir, 'settings.json'))).toBe(0o600)
    expect(mode(join(dir, 'proxy-auth.json'))).toBe(0o600)
    expect(loadProxyAuth(dir)).toEqual({ w1: { username: 'ann', password: 'secret' } })
  })

  it('encrypts the password with the injected codec when available, and never leaves it plain', () => {
    const dir = tmp()
    setProxyAuthCodec({ available: () => true, encrypt: (s) => Buffer.from([...Buffer.from(s)].reverse()), decrypt: (b) => Buffer.from([...b].reverse()).toString() })
    try {
      saveProxyAuth(dir, 'w1', { username: 'ann', password: 'secret' })
      const raw = readFileSync(join(dir, 'proxy-auth.json'), 'utf8')
      expect(raw).not.toContain('secret')
      expect(raw).toContain('ann')
      expect(mode(join(dir, 'proxy-auth.json'))).toBe(0o600)
      expect(loadProxyAuth(dir)).toEqual({ w1: { username: 'ann', password: 'secret' } })
      expect(existsSync(join(dir, 'settings.json')) && readFileSync(join(dir, 'settings.json'), 'utf8').includes('secret')).toBe(false)
    } finally {
      setProxyAuthCodec(undefined)
    }
  })

  it('without encryption it writes plain at 0600 and warns once without the password', () => {
    const dir = tmp()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    saveProxyAuth(dir, 'w1', { username: 'ann', password: 'secret' })
    expect(mode(join(dir, 'proxy-auth.json'))).toBe(0o600)
    expect(loadProxyAuth(dir)).toEqual({ w1: { username: 'ann', password: 'secret' } })
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret')
    warn.mockRestore()
    saveProxyAuth(dir, 'w1', undefined)
    expect(loadProxyAuth(dir)).toEqual({})
  })

  it('picks the credentials of the requesting account\'s session, not just host:port', () => {
    const accounts = [
      { id: 'a', proxy: 'http://p.local:8080' },
      { id: 'b', proxy: 'http://p.local:8080' },
      { id: 'c', shareWith: 'a' },
      { id: 'd' }
    ]
    const auth = { a: { username: 'ua', password: 'pa' }, b: { username: 'ub', password: 'pb' } }
    expect(credentialForAccount(accounts as never, auth, 'b', 'P.local', 8080)).toEqual(auth.b)
    expect(credentialForAccount(accounts as never, auth, 'a', 'p.local', 8080)).toEqual(auth.a)
    expect(credentialForAccount(accounts as never, auth, 'c', 'p.local', 8080)).toEqual(auth.a)
    expect(credentialForAccount(accounts as never, auth, 'a', 'other', 8080)).toBeUndefined()
    expect(credentialForAccount(accounts as never, auth, 'd', 'p.local', 8080)).toBeUndefined()
    expect(credentialForAccount(accounts as never, auth, 'zzz', 'p.local', 8080)).toBeUndefined()
  })
})

describe('restore dialog text (05)', () => {
  it('says accounts must sign in again when the archive has no logins', async () => {
    const m = { ...base, includeLogins: false, extensions: [] }
    ;(window as unknown as { guisedesk: unknown }).guisedesk = {
      pickBackup: async () => ({ file: '/x/a.gdbackup' }), inspectBackup: async () => ({ manifest: m }), restoreBackup: vi.fn()
    }
    const w = mount(BackupDialog, { props: { mode: 'restore' } })
    await w.find('.btn').trigger('click')
    await flushPromises()
    await w.find('input[aria-label="Backup password"]').setValue(PW)
    await w.findAll('.btn').find((b) => b.text() === 'Open backup')!.trigger('click')
    await flushPromises()
    expect(w.find('.warn').text()).toContain('Accounts will need to sign in again.')
  })
})
