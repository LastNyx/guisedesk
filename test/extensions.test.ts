// @vitest-environment jsdom
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { actionClick, checkExtensionUpdates, compareVersions, createExtensionFetcher, enabledFor, listInstalled, loadUpdateTimes, parseExtensionId, parseUpdateVersion, readManifest, findReadyCopy, cleanupLeftovers, safeExternalUrl, mergeSharerExtensions, wantedForPartition, toggleHost, parseToggle, saveUpdateTimes, toggled, updateCheckUrl } from '../src/main/extensions'
import { appendEvent, lostLogins } from '../src/main/events'
import SettingsExtensions from '../src/renderer/src/SettingsExtensions.vue'

const WAWP = 'ekcgkejcjdcmonfpmnljobemcbpnkamh'

describe('extensions (D49)', () => {
  it('parses store links (new and old) and bare ids; rejects others', () => {
    expect(parseExtensionId('https://chromewebstore.google.com/detail/wa-web-plus-by-elbruz-tec/ekcgkejcjdcmonfpmnljobemcbpnkamh?hl=en')).toBe(WAWP)
    expect(parseExtensionId('https://chrome.google.com/webstore/detail/x/ekcgkejcjdcmonfpmnljobemcbpnkamh')).toBe(WAWP)
    expect(parseExtensionId(' ' + WAWP + ' ')).toBe(WAWP)
    expect(parseExtensionId('https://evil.example/detail/x/ekcgkejcjdcmonfpmnljobemcbpnkamh')).toBeNull()
    expect(parseExtensionId('hello')).toBeNull()
  })
  it('enabledFor keeps only installed ids; toggled adds and removes once', () => {
    expect(enabledFor({ extensions: [WAWP, 'zzz'] }, [WAWP])).toEqual([WAWP])
    expect(enabledFor({}, [WAWP])).toEqual([])
    expect(toggled(undefined, WAWP, true)).toEqual([WAWP])
    expect(toggled([WAWP], WAWP, true)).toEqual([WAWP])
    expect(toggled([WAWP], WAWP, false)).toEqual([])
  })
  it('listInstalled reads names (with __MSG_ locales) and versions', () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    const d = join(root, WAWP, '5.2.9_0')
    mkdirSync(join(d, '_locales', 'en'), { recursive: true })
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ name: '__MSG_appName__', default_locale: 'en' }))
    writeFileSync(join(d, '_locales', 'en', 'messages.json'), JSON.stringify({ appName: { message: 'WA Web Plus' } }))
    mkdirSync(join(root, 'not-an-id'))
    expect(listInstalled(root).map(({ id, name, version }) => ({ id, name, version }))).toEqual([{ id: WAWP, name: 'WA Web Plus', version: '5.2.9' }])
  })
})

describe('toolbar click target (D54)', () => {
  it('opens the popup of an MV3 action or MV2 browser_action that declares default_popup', () => {
    expect(actionClick({ manifest_version: 3, action: { default_popup: 'popup.html' } })).toEqual({ kind: 'popup', popup: 'popup.html' })
    expect(actionClick({ manifest_version: 2, browser_action: { default_popup: ' ui.html ' } })).toEqual({ kind: 'popup', popup: 'ui.html' })
  })
  it('dispatches onClicked when there is no popup, a blank one, or no declarative action at all', () => {
    expect(actionClick({ manifest_version: 3, action: {} })).toEqual({ kind: 'onClicked' })
    expect(actionClick({ manifest_version: 3, action: { default_popup: '  ' } })).toEqual({ kind: 'onClicked' })
    expect(actionClick({ manifest_version: 3, action: 'x' })).toEqual({ kind: 'onClicked' })
    expect(actionClick({ manifest_version: 2, action: { default_popup: 'wrong-key.html' } })).toEqual({ kind: 'onClicked' })
    expect(actionClick({ manifest_version: 3, browser_action: { default_popup: 'wrong-key.html' } })).toEqual({ kind: 'onClicked' })
    expect(actionClick(null)).toEqual({ kind: 'onClicked' })
  })
  it('readManifest reads a real folder and survives a missing manifest', () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ name: 'WA Web Plus', manifest_version: 3 }))
    expect(readManifest(root)).toMatchObject({ name: 'WA Web Plus', manifest_version: 3 })
    expect(readManifest(join(root, 'nope'))).toEqual({})
  })
})

describe('extension auto-update (D56)', () => {
  const A = 'a'.repeat(32)
  const B = 'b'.repeat(32)
  const row = (id: string, name: string, version: string) => ({ id, name, version, path: `/x/${id}/${version}_0` })
  const unpack = (root: string, id: string, name: string) => {
    const d = join(root, id, name)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'manifest.json'), '{}')
    return d
  }

  it('builds the Chrome Web Store update-service URL', () => {
    expect(updateCheckUrl(WAWP, '146.0.0.0')).toBe(
      'https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=146.0.0.0&acceptformat=crx2,crx3&x=id%3D' + WAWP + '%26uc'
    )
  })

  it('parses the version from update-check XML and rejects bad answers', () => {
    expect(parseUpdateVersion('<gupdate><updatecheck status="ok" version="5.2.10"/></gupdate>')).toBe('5.2.10')
    expect(parseUpdateVersion("<updatecheck version='1.2'/>")).toBe('1.2')
    expect(parseUpdateVersion('<updatecheck status="noupdate"/>')).toBeNull()
    expect(parseUpdateVersion('<updatecheck version="beta"/>')).toBeNull()
    expect(parseUpdateVersion('')).toBeNull()
  })

  it('checks every installed extension and keeps only versions that are newer', async () => {
    const installed = [row(A, 'A', '5.2.9'), row(B, 'B', '1.0')]
    const urls: string[] = []
    const got = await checkExtensionUpdates({
      installed,
      chromeVersion: '146',
      fetchText: async (url) => {
        urls.push(url)
        return url.includes(A) ? '<updatecheck version="5.2.10"/>' : '<updatecheck version="1.0"/>'
      }
    })
    expect(got).toEqual([{ id: A, current: '5.2.9', version: '5.2.10' }])
    expect(urls).toHaveLength(2)
  })

  it('one failed answer does not hide another extension update', async () => {
    const got = await checkExtensionUpdates({
      installed: [row(A, 'A', '5.2.9'), row(B, 'B', '1.0')],
      chromeVersion: '146',
      fetchText: async (url) => {
        if (url.includes(A)) throw new Error('offline')
        return '<updatecheck version="1.1"/>'
      }
    })
    expect(got).toEqual([{ id: B, current: '1.0', version: '1.1' }])
  })

  it('stores and reads the last update dates', () => {
    const d = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    expect(loadUpdateTimes(d)).toEqual({})
    saveUpdateTimes(d, { [A]: '2026-11-27' })
    expect(loadUpdateTimes(d)).toEqual({ [A]: '2026-11-27' })
  })

  it('force downloads a new copy even when an old one is installed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    unpack(root, WAWP, '5.2.9_0')
    const download = vi.fn(async (id: string, dir: string) => unpack(dir, id, '5.2.10_0'))
    const fetch = createExtensionFetcher(root, download)
    expect(await fetch(WAWP)).toBe(join(root, WAWP, '5.2.9_0'))
    expect(download).not.toHaveBeenCalled()
    expect(await fetch(WAWP, true)).toBe(join(root, WAWP, '5.2.10_0'))
    expect(download).toHaveBeenCalledOnce()
  })
})

describe('Settings > Extensions', () => {
  it('adds from a link, toggles per account and removes', async () => {
    const row = { id: WAWP, name: 'WA Web Plus', version: '5.2.9' }
    const acc = { id: 'wa1', serviceId: 'whatsapp', label: 'Personal', colour: '#000', order: 0 }
    const setExtension = vi.fn(async () => ({ accounts: [{ ...acc, extensions: [WAWP] }], disabledServices: [] }))
    ;(window as unknown as { guisedesk: unknown }).guisedesk = {
      extensions: async () => [],
      installExtension: vi.fn(async () => ({ ok: true, list: [row] })),
      removeExtension: vi.fn(async () => []),
      setExtension
    }
    const w = mount(SettingsExtensions, { props: { accounts: [acc] } })
    await flushPromises()
    expect(w.text()).toContain('No extensions yet')
    await w.find('input').setValue('https://chromewebstore.google.com/detail/x/' + WAWP)
    await w.find('.btn.pri').trigger('click')
    await flushPromises()
    const card = w.find(`[data-ext="${WAWP}"]`)
    expect(card.text()).toContain('WA Web Plus')
    await card.find('.tg').trigger('click')
    await flushPromises()
    expect(setExtension).toHaveBeenCalledWith('wa1', WAWP, true)
    expect(w.find(`[data-ext="${WAWP}"] .tg`).classes()).toContain('on')
    await w.find(`[data-ext="${WAWP}"] .btn`).trigger('click')
    await flushPromises()
    expect(w.find(`[data-ext="${WAWP}"]`).exists()).toBe(false)
  })
  it('shows the version with its updated date and checks for updates on demand', async () => {
    const row = { id: WAWP, name: 'WA Web Plus', version: '5.2.10', updated: '2026-11-27' }
    const check = vi.fn(async () => ({ checked: 1, updated: [{ id: WAWP, version: '5.2.10' }] }))
    ;(window as unknown as { guisedesk: unknown }).guisedesk = { extensions: async () => [row], checkExtensionUpdates: check }
    const w = mount(SettingsExtensions, { props: { accounts: [] } })
    await flushPromises()
    expect(w.find(`[data-ext="${WAWP}"] .updated`).text()).toBe('Updated 2026-11-27')
    await w.find('.btn').trigger('click')
    await flushPromises()
    expect(check).toHaveBeenCalledOnce()
    expect(w.text()).toContain('1 updated: WA Web Plus 5.2.10')
  })

  it('a bad link shows the error from main', async () => {
    ;(window as unknown as { guisedesk: unknown }).guisedesk = {
      extensions: async () => [],
      installExtension: async () => ({ error: 'Paste a Chrome Web Store link' })
    }
    const w = mount(SettingsExtensions, { props: { accounts: [] } })
    await flushPromises()
    await w.find('input').setValue('nope')
    await w.find('.btn.pri').trigger('click')
    await flushPromises()
    expect(w.find('.hint.warn').text()).toBe('Paste a Chrome Web Store link')
  })
})

describe('events log (D50)', () => {
  it('lostLogins reports only logins present before and gone now', () => {
    expect(lostLogins({ a: true, b: true, c: false }, { a: false, b: true, c: false, d: false })).toEqual(['a'])
  })
  it('appendEvent writes timestamped lines', () => {
    const d = mkdtempSync(join(tmpdir(), 'gd-ev-'))
    appendEvent(d, 'start v1', new Date('2026-11-27T01:00:00Z'))
    appendEvent(d, 'quit\nx', new Date('2026-11-27T01:00:05Z'))
    expect(readFileSync(join(d, 'events.log'), 'utf8')).toBe('2026-11-27T01:00:00.000Z start v1\n2026-11-27T01:00:05.000Z quit x\n')
  })
})

describe('extension download (D49)', () => {
  const unpack = (root: string, id: string, name: string, manifest = true) => {
    const d = join(root, id, name)
    mkdirSync(d, { recursive: true })
    if (manifest) writeFileSync(join(d, 'manifest.json'), '{}')
    return d
  }
  it('readyCopy picks the newest complete version and removes leftovers of a broken install', () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    unpack(root, WAWP, '1fa783e5-bcb5-4cfc-b5a6-245578a01099')
    unpack(root, WAWP, '5.2.10_0', false)
    unpack(root, WAWP, '5.2.8_0')
    const best = unpack(root, WAWP, '5.2.9_0')
    expect(findReadyCopy(root, WAWP)).toBe(best)
    expect(readdirSync(join(root, WAWP)).length).toBe(4)
    cleanupLeftovers(root, WAWP)
    expect(readdirSync(join(root, WAWP)).sort()).toEqual(['5.2.8_0', '5.2.9_0'])
    expect(findReadyCopy(root, 'none')).toBeNull()
    expect(compareVersions([5, 2, 10], [5, 2, 9])).toBeGreaterThan(0)
  })
  it('the ENOTEMPTY case: an empty version folder left by a failed rename is cleared, then downloaded once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    unpack(root, WAWP, '1fa783e5-bcb5-4cfc-b5a6-245578a01099')
    unpack(root, WAWP, '5.2.9_0', false)
    const download = vi.fn(async (id: string, dir: string) => {
      expect(existsSync(join(dir, id, '5.2.9_0'))).toBe(false)
      return unpack(dir, id, '5.2.9_0')
    })
    const fetch = createExtensionFetcher(root, download)
    const [a, b, c] = await Promise.all([fetch(WAWP), fetch(WAWP), fetch(WAWP)])
    expect(download).toHaveBeenCalledOnce()
    expect(a).toBe(b); expect(b).toBe(c)
    expect(await fetch(WAWP)).toBe(a)
    expect(download).toHaveBeenCalledOnce()
  })
})

describe('extension fixes (04)', () => {
  const unpack = (root: string, id: string, name: string, manifest = true) => {
    const d = join(root, id, name)
    mkdirSync(d, { recursive: true })
    if (manifest) writeFileSync(join(d, 'manifest.json'), '{}')
    return d
  }
  it('only http(s) urls from extensions go out', () => {
    expect(safeExternalUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(safeExternalUrl('http://example.com')).toBe('http://example.com/')
    for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://x/y', 'chrome://settings', 'nope', '', undefined, 5]) expect(safeExternalUrl(u)).toBeNull()
  })
  it('listing during an in-flight install deletes nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    let release!: () => void
    const download = vi.fn(async (id: string, dir: string) => {
      unpack(dir, id, 'tmp-uuid')
      unpack(dir, id, '5.2.9_0', false)
      await new Promise<void>((r) => (release = r))
      return unpack(dir, id, '5.2.9_1', true)
    })
    const fetch = createExtensionFetcher(root, download)
    const p = fetch(WAWP)
    expect(listInstalled(root)).toEqual([])
    expect(findReadyCopy(root, WAWP)).toBeNull()
    expect(readdirSync(join(root, WAWP)).sort()).toEqual(['5.2.9_0', 'tmp-uuid'])
    release()
    await p
  })
  it('the fetcher removes leftovers right before downloading', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    unpack(root, WAWP, 'tmp-uuid')
    const download = vi.fn(async (id: string, dir: string) => {
      expect(existsSync(join(dir, id, 'tmp-uuid'))).toBe(false)
      return unpack(dir, id, '1.0_0')
    })
    await createExtensionFetcher(root, download)(WAWP)
    expect(download).toHaveBeenCalledOnce()
  })
  it('remove waits for an in-flight download to settle', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-ext-'))
    let release!: () => void
    const fetch = createExtensionFetcher(root, async (id, dir) => {
      await new Promise<void>((r) => (release = r))
      return unpack(dir, id, '1.0_0')
    })
    const p = fetch(WAWP)
    const order: string[] = []
    const idle = fetch.idle(WAWP).then(() => order.push('idle'))
    await Promise.resolve()
    expect(order).toEqual([])
    release()
    await p
    await idle
    expect(order).toEqual(['idle'])
    await fetch.idle(WAWP)
    const failing = createExtensionFetcher(root, async () => { throw new Error('x') })
    const f = failing('b'.repeat(32)).catch(() => 'failed')
    await failing.idle('b'.repeat(32))
    expect(await f).toBe('failed')
  })
  it('wanted set per partition is the host list only (08)', () => {
    const A = WAWP, B = 'b'.repeat(32)
    const accs = [
      { id: 'ig', extensions: [A] },
      { id: 'th', shareWith: 'ig', extensions: [B] },
      { id: 'other', extensions: [B] }
    ]
    expect(wantedForPartition(accs[0], accs, [A, B])).toEqual([A])
    expect(wantedForPartition(accs[1], accs, [A, B])).toEqual([A])
    expect(wantedForPartition(accs[2], accs, [A, B])).toEqual([B])
    expect(wantedForPartition(accs[0], accs, [B])).toEqual([])
  })
  it('a sharer own list is merged into its host once and cleared (08)', () => {
    const A = WAWP, B = 'b'.repeat(32)
    const accs = [
      { id: 'ig', extensions: [A] },
      { id: 'th', shareWith: 'ig', extensions: [A, B] },
      { id: 'orphan', shareWith: 'gone', extensions: [B] },
      { id: 'plain' }
    ]
    const r = mergeSharerExtensions(accs)
    expect(r.accounts[0].extensions).toEqual([A, B])
    expect('extensions' in r.accounts[1]).toBe(false)
    expect(r.accounts[2].extensions).toEqual([B])
    expect(r.changed.sort()).toEqual(['ig', 'th'])
    expect(accs[1].extensions).toEqual([A, B])
    const again = mergeSharerExtensions(r.accounts)
    expect(again.changed).toEqual([])
  })
  it('remove: no new download for an id being removed; settle gives up after the timeout and logs (08)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'extr-'))
    const id = 'c'.repeat(32)
    let calls = 0
    let release!: () => void
    const download = vi.fn(async () => { calls++; await new Promise<void>((r) => (release = r)); return join(root, 'x') })
    const fetch = createExtensionFetcher(root, download)
    const first = fetch(id).catch(() => 'x')
    fetch.removing.add(id)
    await expect(fetch(id)).rejects.toThrow(/removed/)
    expect(calls).toBe(1)
    const lines: string[] = []
    vi.useFakeTimers()
    const done = fetch.settle(id, 60_000, (l) => lines.push(l))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await done).toBe(false)
    vi.useRealTimers()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(id)
    release()
    await first
    expect(await fetch.settle(id, 60_000)).toBe(true)
    fetch.removing.delete(id)
  })
  it('a sharer cannot toggle; the host can', () => {
    const accs = [{ id: 'ig' }, { id: 'th', shareWith: 'ig' }]
    expect(toggleHost(accs, 'th')).toBeNull()
    expect(toggleHost(accs, 'ig')?.id).toBe('ig')
    expect(toggleHost(accs, 'zz')).toBeNull()
  })
  it('accounts:extension validator rejects bad input and non-app senders', () => {
    const ok = [true, 'ig', WAWP, true] as const
    expect(parseToggle(...ok)).toEqual({ id: 'ig', extId: WAWP, on: true })
    expect(parseToggle(false, 'ig', WAWP, true)).toBeNull()
    expect(parseToggle(true, 5, WAWP, true)).toBeNull()
    expect(parseToggle(true, 'ig', '../x', true)).toBeNull()
    expect(parseToggle(true, 'ig', WAWP.toUpperCase(), true)).toBeNull()
    expect(parseToggle(true, 'ig', WAWP, 'yes')).toBeNull()
  })
  it('Settings shows a sharer read-only with the host name', async () => {
    const row = { id: WAWP, name: 'WA', version: '1' }
    const ig = { id: 'ig', serviceId: 'instagram', label: 'Insta', colour: '#000', order: 0, extensions: [WAWP] }
    const th = { id: 'th', serviceId: 'threads', label: 'Thr', colour: '#000', order: 1, shareWith: 'ig' }
    const setExtension = vi.fn(async () => ({ accounts: [ig, th], disabledServices: [] }))
    ;(window as unknown as { guisedesk: unknown }).guisedesk = { extensions: async () => [row], setExtension }
    const w = mount(SettingsExtensions, { props: { accounts: [ig, th] } })
    await flushPromises()
    const rows = w.findAll('.sr')
    const sharer = rows.find((r) => r.text().includes('Thr'))!
    expect(sharer.text()).toContain('Set on Insta')
    expect(sharer.find('.tg').exists()).toBe(false)
    expect(sharer.find('.on').exists() || sharer.text().includes('On')).toBe(true)
  })
})

describe('TopBar puzzle chip', () => {
  it('shows while awake and emits extensions', async () => {
    const { default: TopBar } = await import('../src/renderer/src/TopBar.vue')
    const acc = { id: 'wa1', serviceId: 'whatsapp', label: 'P', colour: '#000', order: 0 }
    const w = mount(TopBar, { props: { account: acc, asleep: false } })
    await w.find('.extbtn').trigger('click')
    expect(w.emitted('extensions')).toHaveLength(1)
    expect(mount(TopBar, { props: { account: acc, asleep: true } }).find('.extbtn').exists()).toBe(false)
  })
})
