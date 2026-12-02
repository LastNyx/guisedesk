<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { PickerOption } from '../../main/signin'

defineProps<{ account: string; provider: string; options: PickerOption[] }>()
const emit = defineEmits<{ choose: [choice: { kind: 'identity'; id: string } | { kind: 'new' } | { kind: 'none' } | null] }>()
const veil = ref<HTMLElement>()
onMounted(() => veil.value?.focus())
</script>

<template>
  <div ref="veil" class="veil" tabindex="-1" @keydown.esc.stop="emit('choose', null)" @click.self="emit('choose', null)">
    <div class="glass picker" role="dialog" :aria-label="`${provider} sign-in`">
      <button class="ib x" title="Close (Esc)" aria-label="Close" @click="emit('choose', null)"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
      <h3>Sign in with {{ provider }}</h3>
      <p class="sub">Which {{ provider }} account should {{ account }} use? Accounts you pick the same one for share that login.</p>
      <div v-for="o in options" :key="o.id" class="row idn" @click="emit('choose', { kind: 'identity', id: o.id })">
        <div class="t">
          <div class="nm">{{ o.label }}</div>
          <div v-if="o.proxyDiffers" class="hint warn">Google may ask you to verify: this account uses a different proxy.</div>
        </div>
        <div class="st" :class="{ out: o.state === 'signed-out' }">{{ o.state === 'signed-out' ? 'Signed out' : 'Signed in' }}</div>
      </div>
      <div v-if="!options.length" class="hint none">No saved {{ provider }} accounts yet.</div>
      <div class="btns col">
        <button class="btn" @click="emit('choose', { kind: 'new' })">Add new {{ provider }} account</button>
        <button class="btn" @click="emit('choose', { kind: 'none' })">Just this account, don't save</button>
        <button class="btn" @click="emit('choose', null)">Cancel</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.picker { width: 440px; }
.row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 8px; cursor: pointer; }
.row:hover { background: #ffffff10; }
.t { flex: 1; min-width: 0; }
.nm { font-weight: 600; overflow-wrap: anywhere; }
.st { color: var(--muted); font-size: 12.5px; }
.st.out { color: var(--accent); }
.none { margin: 4px 0 8px; }
.col { flex-direction: column; align-items: stretch; margin-top: 12px; }
</style>
