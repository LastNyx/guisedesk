// Data only: service presets. No electron imports (the renderer reads this too).
import type { BlurHint } from '../preload/blur'
export type Kind = 'chat' | 'feed'

export interface Preset {
  id: string
  name: string
  startUrl: string
  /** Badge shown at the avatar corner: short glyph on a brand colour. */
  icon: { glyph: string; bg: string }
  kind: Kind
  /** Hosts (and their subdomains) that count as the same service. */
  hosts: string[]
  /** The service's own domains (never CDN or login hosts): a link to one opens in this service (D40). */
  homeHosts: string[]
  userAgent: string
  /** Services of one company that may share a login (D36). */
  family?: 'meta'
  /** Selectors for a post that is not a link: its container and the permalink inside it (D38). */
  postLink?: { container: string; link: string }
  /** Posts container whose big media (by rendered size) is blurred until hovered (D42, D43). */
  blurMedia?: BlurHint
  /** CSS inserted into the feed view to shrink feed media and widen the feed (D87-D90); each account can switch it off. */
  compactMedia?: { css: string }
  /** The service can keep text of messages deleted for everyone (D47b); each account switches it on. */
  keepDeleted?: boolean
  /** Mouse drag scrolls sideways rows of media (D44). */
  dragScroll?: boolean
  /** Grid tiles that open in a peek pane beside the grid (D80); `paneCss` hides the site's chrome inside the pane (D81). */
  peek?: { tile: string; exclude: string; paneCss: string }
}

// Plain Chrome UA, no Electron or app tokens (WhatsApp Web refuses Electron's).
export const CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'

const p = (
  id: string, name: string, startUrl: string, glyph: string, bg: string, kind: Kind, hosts: string[], homeHosts: string[]
): Preset => ({ id, name, startUrl, icon: { glyph, bg }, kind, hosts, homeHosts, userAgent: CHROME_UA })

const META = ['instagram', 'threads', 'facebook']

// Best effort post permalink hints (D38, D46); they drift as the sites change.
const POSTLINK: Record<string, NonNullable<Preset['postLink']>> = {
  threads: { container: '[data-pressable-container]', link: 'a[href*="/post/"]' },
  x: { container: 'article', link: 'a[href*="/status/"]:has(time)' },
  instagram: { container: 'article', link: 'a[href*="/p/"], a[href*="/reel/"]' },
  facebook: { container: '[role="article"]', link: 'a[href*="/posts/"], a[href*="/permalink"], a[href*="story_fbid"]' }
}

export const PRESETS: Preset[] = [
  p('whatsapp', 'WhatsApp', 'https://web.whatsapp.com/', 'W', '#25d366', 'chat', ['whatsapp.com', 'whatsapp.net'], ['whatsapp.com']),
  p('discord', 'Discord', 'https://discord.com/app', 'D', '#5865f2', 'chat', ['discord.com', 'discordapp.com', 'discord.gg', 'discordapp.net'], ['discord.com', 'discord.gg']),
  p('instagram', 'Instagram', 'https://www.instagram.com/', 'I', '#c13584', 'feed', ['instagram.com', 'cdninstagram.com', 'facebook.com', 'fbcdn.net'], ['instagram.com']),
  p('facebook', 'Facebook', 'https://www.facebook.com/', 'f', '#1877f2', 'feed', ['facebook.com', 'fbcdn.net', 'fb.com'], ['facebook.com', 'fb.com']),
  p('x', 'X', 'https://x.com/', 'X', '#000000', 'feed', ['x.com', 'twitter.com', 'twimg.com'], ['x.com', 'twitter.com']),
  p('threads', 'Threads', 'https://www.threads.com/', '@', '#000000', 'feed', ['threads.com', 'threads.net', 'instagram.com', 'cdninstagram.com', 'fbcdn.net'], ['threads.com', 'threads.net']),
  p('tiktok', 'TikTok', 'https://www.tiktok.com/', 'T', '#000000', 'feed', ['tiktok.com', 'tiktokcdn.com', 'tiktokv.com'], ['tiktok.com'])
].map((x) => (META.includes(x.id) ? { ...x, family: 'meta' as const } : x))
  .map((x) => (POSTLINK[x.id] ? { ...x, postLink: POSTLINK[x.id] } : x))

// Best effort container selectors (D42, D43); they drift as the sites change. Media is picked by size, not selector.
const BLUR: Record<string, NonNullable<Preset['blurMedia']>> = {
  x: { container: 'article' },
  threads: { container: '[data-pressable-container]' },
  instagram: { container: 'article' },
  facebook: { container: '[role="article"]' },
  // Parts mode (D48): the smallest element of each part (messages, chat-list previews, avatars, names), lightly blurred.
  whatsapp: {
    container: '#app',
    parts: {
      messages: ['#main [data-id] .copyable-text', '#main [data-id] span.selectable-text', '#main [data-id] img', '#main [data-id] video'],
      previews: ['#pane-side [role="gridcell"] > div:nth-child(2) span[dir]'],
      avatars: ['#pane-side img', '#main header img'],
      names: ['#pane-side [role="gridcell"] > div:first-child span[title]', '#pane-side [role="gridcell"] > div:first-child span[dir="auto"]', '#main header span[title]', '#main header span[dir="auto"]']
    },
    exclude: ['footer', '[contenteditable="true"]'],
    strength: 'light'
  }
}
for (const x of PRESETS) if (BLUR[x.id]) x.blurMedia = BLUR[x.id]
for (const x of PRESETS) if (x.id === 'x') x.dragScroll = true
for (const x of PRESETS) if (x.id === 'whatsapp') x.keepDeleted = true
// Best effort (D80, D81): Explore/profile tiles are real post links; the pane CSS drops Instagram's nav chrome and drifts with the site.
for (const x of PRESETS)
  if (x.id === 'instagram')
    x.peek = { tile: 'a[href*="/p/"], a[href*="/reel/"]', exclude: 'article, [role="dialog"]', paneCss: 'nav, [role="navigation"], footer { display: none !important; }' }

// Best effort (D87-D90); X's markup drifts, so the planner tunes this live. Sizes are the custom properties at the top.
// Media boxes use inline padding-bottom spacers with absolute children, so the cap shrinks the box (aspect-ratio + max-height), not just clips it.
const X_COMPACT_CSS = `
:root { --gd-media-multi: 300px; --gd-media-single: 380px; }
[data-testid="sidebarColumn"] { display: none !important; }
[data-testid="primaryColumn"] { max-width: none !important; width: auto !important; flex: 1 1 auto !important; }
article[data-testid="tweet"] [data-testid="tweetPhoto"],
article[data-testid="tweet"] [data-testid="videoPlayer"] { max-height: var(--gd-media-single) !important; }
article[data-testid="tweet"] [data-testid="tweetPhoto"] img { object-fit: contain !important; }
article[data-testid="tweet"] [data-testid="tweetPhoto"] > div:first-child { padding-bottom: 0 !important; height: var(--gd-media-single) !important; }
article[data-testid="tweet"] div:has(> [data-testid="tweetPhoto"] ~ [data-testid="tweetPhoto"]) [data-testid="tweetPhoto"],
article[data-testid="tweet"] div:has(> div > [data-testid="tweetPhoto"] ~ div > [data-testid="tweetPhoto"]) [data-testid="tweetPhoto"] { max-height: var(--gd-media-multi) !important; height: var(--gd-media-multi) !important; }
article[data-testid="tweet"] [data-testid="videoPlayer"] video { max-height: var(--gd-media-single) !important; object-fit: contain !important; }
[aria-modal="true"] [data-testid="tweetPhoto"], [aria-modal="true"] [data-testid="videoPlayer"] { max-height: none !important; height: auto !important; }
`
for (const x of PRESETS) if (x.id === 'x') x.compactMedia = { css: X_COMPACT_CSS }

/** Custom URL service: kind feed by default; start URL and hosts come from the account. */
export const CUSTOM_PRESET_ID = 'custom'

export function presetFor(serviceId: string): Preset | undefined {
  return PRESETS.find((x) => x.id === serviceId)
}

export function kindOf(serviceId: string): Kind {
  return presetFor(serviceId)?.kind ?? 'feed'
}
