<script setup lang="ts">
// Bar over the peek pane (D81): drawn by the renderer at the rect main gives; the pane view sits right below it.
defineProps<{ index: number; total: number; rect: { x: number; y: number; width: number; height: number } }>()
const emit = defineEmits<{ act: [act: 'prev' | 'next' | 'full' | 'popup' | 'copy' | 'close'] }>()
</script>

<template>
  <div class="peekbar" :style="{ left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px' }">
    <span class="peekpos">{{ index + 1 }} of {{ total }} loaded</span>
    <button class="ib" title="Previous (K)" aria-label="Previous" :disabled="index <= 0" @click="emit('act', 'prev')"><svg class="i" viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6" /></svg></button>
    <button class="ib" title="Next (J)" aria-label="Next" :disabled="index >= total - 1" @click="emit('act', 'next')"><svg class="i" viewBox="0 0 24 24"><path d="M9 18l6-6-6-6" /></svg></button>
    <button class="ib" title="Open in main view" aria-label="Open in main view" @click="emit('act', 'full')"><svg class="i" viewBox="0 0 24 24"><path d="M15 3h6v6M10 14L21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" /></svg></button>
    <button class="ib" title="Open in popup window" aria-label="Open in popup window" @click="emit('act', 'popup')"><svg class="i" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 9h18" /></svg></button>
    <button class="ib" title="Copy link" aria-label="Copy link" @click="emit('act', 'copy')"><svg class="i" viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></svg></button>
    <kbd class="peekkey">Esc</kbd>
    <button class="ib" title="Close (Esc)" aria-label="Close" @click="emit('act', 'close')"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
  </div>
</template>

<style scoped>
.peekbar { position: fixed; display: flex; align-items: center; gap: 6px; padding: 0 8px 0 12px; box-sizing: border-box; background: var(--card); border: 1px solid var(--line); border-radius: 10px 10px 0 0; z-index: 1; }
.peekpos { flex: 1; min-width: 0; font-size: 12px; font-weight: 700; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.peekbar .ib { width: 28px; height: 28px; }
.peekbar .ib:disabled { opacity: 0.35; cursor: default; pointer-events: none; }
.peekkey { font: 700 10px inherit; letter-spacing: 0.06em; padding: 2px 6px; border-radius: 4px; background: var(--raise); color: var(--muted); }
</style>
