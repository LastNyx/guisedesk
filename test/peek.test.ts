// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { isEditable, markTiles, parsePaneHint, parsePeekHint, peekKey, peekTarget, tileList } from '../src/preload/peek'
import { createPeek, switchPlan } from '../src/main/peek'
import { PRESETS } from '../src/main/presets'

const hint = { tile: 'a[href*="/p/"], a[href*="/reel/"]', exclude: 'article, [role="dialog"]', paneCss: 'nav { display: none !important; }' }
const abs = (p: string) => new URL(p, location.href).href
const click = (target: Element, o: object = {}) => ({ button: 0, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, target, ...o })

beforeEach(() => {
  document.body.innerHTML = `
    <div id="grid">
      <a href="/p/AAA/" id="a"><img id="ai"></a>
      <a href="/reel/BBB/" id="b"></a>
      <a href="/p/AAA/" id="adup"></a>
      <a href="/p/CCC/" id="c"></a>
      <a href="/explore/tags/x/" id="tag"></a>
    </div>
    <article><a href="/p/FEED/" id="feed"><span id="fs"></span></a></article>
    <div role="dialog"><a href="/p/DLG/" id="dlg"></a></div>
    <input id="in"><div contenteditable="true"><b id="ce"></b></div><p id="plain"></p>`
})
const el = (id: string) => document.getElementById(id)!

describe('peekTarget', () => {
  it('plain left-click on a tile (or inside it) gives the anchor', () => {
    expect(peekTarget(click(el('a')), hint)).toBe(el('a'))
    expect(peekTarget(click(el('ai')), hint)).toBe(el('a'))
    expect(peekTarget(click(el('b')), hint)).toBe(el('b'))
  })
  it('middle click and any modifier give null', () => {
    expect(peekTarget(click(el('a'), { button: 1 }), hint)).toBeNull()
    for (const k of ['ctrlKey', 'shiftKey', 'metaKey', 'altKey']) expect(peekTarget(click(el('a'), { [k]: true }), hint)).toBeNull()
  })
  it('tiles inside article or dialog, other links and other elements give null', () => {
    expect(peekTarget(click(el('feed')), hint)).toBeNull()
    expect(peekTarget(click(el('fs')), hint)).toBeNull()
    expect(peekTarget(click(el('dlg')), hint)).toBeNull()
    expect(peekTarget(click(el('tag')), hint)).toBeNull()
    expect(peekTarget(click(el('plain')), hint)).toBeNull()
  })
})

describe('tileList', () => {
  it('absolute hrefs in document order, de-duplicated, without article/dialog tiles', () => {
    expect(tileList(document, hint)).toEqual([abs('/p/AAA/'), abs('/reel/BBB/'), abs('/p/CCC/')])
  })
})

describe('isEditable', () => {
  it('input and contenteditable (and inside it) yes, plain no', () => {
    expect(isEditable(el('in'))).toBe(true)
    expect(isEditable(el('ce'))).toBe(true)
    expect(isEditable(el('plain'))).toBe(false)
    expect(isEditable(null)).toBe(false)
  })
})

describe('peekKey', () => {
  it('maps the keys of D82', () => {
    for (const k of ['ArrowLeft', 'k', 'K']) expect(peekKey(k)).toBe('prev')
    for (const k of ['ArrowRight', 'j', 'J']) expect(peekKey(k)).toBe('next')
    expect(peekKey('Escape')).toBe('close')
    expect(peekKey('x')).toBeNull()
  })
})

describe('hints from argv', () => {
  it('parse both, null when missing or broken', () => {
    expect(parsePeekHint(['--gd-service', '--gd-peek=' + JSON.stringify(hint)])).toEqual(hint)
    expect(parsePaneHint(['--gd-peekpane=' + JSON.stringify(hint)])).toEqual(hint)
    expect(parsePeekHint(['--gd-peekpane=' + JSON.stringify(hint)])).toBeNull()
    expect(parsePeekHint(['--gd-peek={bad'])).toBeNull()
    expect(parsePaneHint(['--gd-peekpane={"tile":1}'])).toBeNull()
  })
})

describe('markTiles', () => {
  it('marks seen tiles (not the current one) and the current one', () => {
    markTiles(document, hint, [abs('/p/AAA/'), abs('/reel/BBB/')], abs('/reel/BBB/'))
    expect(el('a').hasAttribute('data-gd-seen')).toBe(true)
    expect(el('adup').hasAttribute('data-gd-seen')).toBe(true)
    expect(el('b').hasAttribute('data-gd-seen')).toBe(false)
    expect(el('b').hasAttribute('data-gd-current')).toBe(true)
    expect(el('c').hasAttribute('data-gd-seen')).toBe(false)
    markTiles(document, hint, [], null)
    expect(document.querySelectorAll('[data-gd-seen],[data-gd-current]').length).toBe(0)
  })
})

describe('createPeek', () => {
  const list = ['u0', 'u1', 'u2']
  it('moves inside the list, null at the ends', () => {
    const p = createPeek()
    p.open(list, 1)
    expect([p.current(), p.index(), p.total()]).toEqual(['u1', 1, 3])
    expect(p.move('next')).toBe('u2')
    expect(p.move('next')).toBeNull()
    expect(p.current()).toBe('u2')
    expect(p.move('prev')).toBe('u1')
    expect(p.move('prev')).toBe('u0')
    expect(p.move('prev')).toBeNull()
  })
  it('preloadUrl is the next one, null at the end', () => {
    const p = createPeek()
    p.open(list, 0)
    expect(p.preloadUrl()).toBe('u1')
    p.open(list, 2)
    expect(p.preloadUrl()).toBeNull()
  })
  it('seen holds every url shown since open until reset', () => {
    const p = createPeek()
    p.open(list, 0)
    p.move('next')
    expect([...p.seen()]).toEqual(['u0', 'u1'])
    p.reset()
    expect([...p.seen()]).toEqual([])
    expect([p.current(), p.total(), p.preloadUrl()]).toEqual([null, 0, null])
  })
  it('ignores an index outside the list', () => {
    const p = createPeek()
    p.open(list, 5)
    expect(p.current()).toBeNull()
  })
})

describe('switchPlan (D86)', () => {
  it('switching away from an open peek parks it, a closed one stays closed', () => {
    expect(switchPlan('ig', 'wa', true, false)).toBe('park')
    expect(switchPlan('ig', 'wa', false, false)).toBe('park')
    expect(switchPlan('ig', 'ig', false, true)).toBe('restore')
  })
  it('coming back restores only a parked-open peek', () => {
    expect(switchPlan('ig', 'ig', false, false)).toBe('none')
    expect(switchPlan('ig', 'ig', true, false)).toBe('none')
  })
  it('no peek account means nothing to do', () => {
    expect(switchPlan(undefined, 'wa', false, false)).toBe('none')
  })
})

describe('instagram preset', () => {
  it('only instagram has a peek hint', () => {
    expect(PRESETS.filter((x) => x.peek).map((x) => x.id)).toEqual(['instagram'])
    const h = PRESETS.find((x) => x.id === 'instagram')!.peek!
    expect(h.tile).toBe('a[href*="/p/"], a[href*="/reel/"]')
    expect(h.exclude).toBe('article, [role="dialog"]')
    expect(h.paneCss).toContain('display: none')
  })
})
