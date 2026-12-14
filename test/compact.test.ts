// @vitest-environment jsdom
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { addAccount, loadAccounts, setCompactMedia } from '../src/main/accounts'
import { compactOn, createCompact } from '../src/main/compact'
import { PRESETS, presetFor } from '../src/main/presets'
import AccountSheet from '../src/renderer/src/AccountSheet.vue'

describe('compactOn (D88)', () => {
  const x = presetFor('x')
  it('is on for X unless explicitly false; off without the preset field', () => {
    expect(compactOn({}, x)).toBe(true)
    expect(compactOn({ compactMedia: true }, x)).toBe(true)
    expect(compactOn({ compactMedia: false }, x)).toBe(false)
    expect(compactOn({}, presetFor('threads'))).toBe(false)
    expect(compactOn({ compactMedia: true }, undefined)).toBe(false)
  })
})

describe('X compact preset (D89)', () => {
  it('carries the css with the hooks and custom properties', () => {
    const css = presetFor('x')!.compactMedia!.css
    for (const s of ['main + aside', 'aspect-ratio', '--x-carousel-bleed', '--gd-media-multi', '--gd-media-single', '--gd-feed-width']) expect(css).toContain(s)
    expect(css).not.toContain('data-testid')
    expect(PRESETS.filter((p) => p.compactMedia).map((p) => p.id)).toEqual(['x'])
  })
})

describe('setCompactMedia', () => {
  it('persists per account and round-trips', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gd-compact-'))
    const a = addAccount(dir, { serviceId: 'x', label: 'a', colour: '#6d5bd0' })
    const b = addAccount(dir, { serviceId: 'x', label: 'b', colour: '#6d5bd0' })
    setCompactMedia(dir, a.id, false)
    expect(loadAccounts(dir).find((x) => x.id === a.id)?.compactMedia).toBe(false)
    expect(loadAccounts(dir).find((x) => x.id === b.id)?.compactMedia).toBeUndefined()
    setCompactMedia(dir, a.id, true)
    expect(loadAccounts(dir).find((x) => x.id === a.id)?.compactMedia).toBe(true)
  })
})

describe('createCompact key bookkeeping', () => {
  const fake = () => {
    let n = 0
    return { insertCSS: vi.fn(async () => 'k' + ++n), removeInsertedCSS: vi.fn(async () => {}), isDestroyed: () => false }
  }
  it('inserts on page load, removes live, inserts again', async () => {
    const wc = fake()
    const c = createCompact()
    await c.onPage(wc, 'css', true)
    expect(wc.insertCSS).toHaveBeenCalledWith('css')
    await c.toggle(wc, 'css', false)
    expect(wc.removeInsertedCSS).toHaveBeenCalledWith('k1')
    await c.toggle(wc, 'css', true)
    expect(wc.insertCSS).toHaveBeenCalledTimes(2)
    await c.toggle(wc, 'css', true)
    expect(wc.removeInsertedCSS).toHaveBeenLastCalledWith('k2')
    await c.onPage(wc, 'css', false)
    expect(wc.insertCSS).toHaveBeenCalledTimes(3)
  })
  it('a new page forgets the old key without removing it', async () => {
    const wc = fake()
    const c = createCompact()
    await c.onPage(wc, 'css', true)
    await c.onPage(wc, 'css', true)
    expect(wc.removeInsertedCSS).not.toHaveBeenCalled()
  })
})

describe('AccountSheet compact switch', () => {
  const acc = (serviceId: string, compactMedia?: boolean) => ({ id: 'a1', serviceId, label: 'L', colour: '#6d5bd0', compactMedia })
  it('shows only with the preset field and emits the flipped value', async () => {
    const q = '[aria-label="Compact media"]'
    expect(mount(AccountSheet, { props: { account: acc('x') } }).find(q).exists()).toBe(true)
    for (const s of ['threads', 'discord']) expect(mount(AccountSheet, { props: { account: acc(s) } }).find(q).exists()).toBe(false)
    const w = mount(AccountSheet, { props: { account: acc('x') } })
    expect(w.find(q).attributes('aria-checked')).toBe('true')
    await w.find(q).trigger('click')
    expect(w.emitted('compact')![0]).toEqual([false])
    expect(mount(AccountSheet, { props: { account: acc('x', false) } }).find(q).attributes('aria-checked')).toBe('false')
  })
})
