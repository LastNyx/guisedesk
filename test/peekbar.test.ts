// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PeekBar from '../src/renderer/src/PeekBar.vue'

const bar = (o: object = {}) => mount(PeekBar, { props: { index: 2, total: 5, rect: { x: 10, y: 20, width: 400, height: 44 }, ...o } })

describe('PeekBar', () => {
  it('shows the position as N of M loaded, at the bar rect', () => {
    const w = bar()
    expect(w.find('.peekpos').text()).toBe('3 of 5 loaded')
    const style = w.find('.peekbar').attributes('style')
    expect(style).toContain('left: 10px')
    expect(style).toContain('width: 400px')
    expect(style).toContain('height: 44px')
  })
  it('disables prev at the first and next at the last', () => {
    const first = bar({ index: 0 })
    expect(first.find('[aria-label="Previous"]').attributes('disabled')).toBeDefined()
    expect(first.find('[aria-label="Next"]').attributes('disabled')).toBeUndefined()
    const last = bar({ index: 4 })
    expect(last.find('[aria-label="Next"]').attributes('disabled')).toBeDefined()
    expect(last.find('[aria-label="Previous"]').attributes('disabled')).toBeUndefined()
  })
  it('each button emits its action', async () => {
    const w = bar()
    const labels: Record<string, string> = { Previous: 'prev', Next: 'next', 'Open in main view': 'full', 'Open in popup window': 'popup', 'Copy link': 'copy', Close: 'close' }
    for (const [label, act] of Object.entries(labels)) {
      await w.find(`[aria-label="${label}"]`).trigger('click')
      expect(w.emitted('act')!.pop()).toEqual([act])
    }
    expect(w.text()).toContain('Esc')
  })
})
