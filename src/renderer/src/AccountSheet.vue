<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { presetFor } from '../../main/presets'
import { effectiveProxy, parseProxy, proxyRules } from '../../main/proxy'
import { effectiveChoice, SLEEP_CHOICES } from '../../main/services'
import { pickerOptions } from '../../main/signin'
import { onPartition } from '../../main/sharing'
import SignInPicker from './SignInPicker.vue'
import { initials } from './initials'
import LogoGlyph from './LogoGlyph.vue'
import { logoStyle } from './logos'

const props = defineProps<{
  account: {
    id: string; serviceId: string; label: string; colour: string; idlePolicy?: string; muted?: boolean; blurMedia?: boolean; compactMedia?: boolean; blurParts?: Record<string, boolean>; keepDeleted?: boolean; keeperUnavailable?: boolean; extensions?: string[]; extError?: string; shareWith?: string; hostId?: string; isHost?: boolean; proxy?: string; proxyUser?: string; signIn?: { google?: string }
    custom?: { name: string; icon?: string }
  }
  accounts?: { id: string; serviceId: string; label: string; shareWith?: string; hostId?: string; isHost?: boolean; proxy?: string; signIn?: { google?: string } }[]
  /** Saved sign-in identities (D64). */
  identities?: { id: string; provider: string; label: string; state: 'signed-in' | 'signed-out' }[]
  /** A save error from main (the address itself is checked here first). */
  proxyError?: string
}>()
const emit = defineEmits<{ policy: [value: string]; mute: [muted: boolean]; blur: [on: boolean]; compact: [on: boolean]; blurPart: [part: string, on: boolean]; keepDeleted: [on: boolean]; proxy: [value: string]; logout: []; remove: []; done: []; signin: [choice: { kind: 'identity'; id: string } | { kind: 'new' } | { kind: 'none' } | { kind: 'unlink' }] }>()

const confirming = ref(false)
const loggedOut = ref(false)
// Shared login (D36): the host this account uses, or the others on this account's partition.
// isHost/hostId come from main (the first remaining member is the host once the original is removed).
const isHost = computed(() => props.account.isHost ?? !props.account.shareWith)
const host = computed(() => (isHost.value ? undefined : props.accounts?.find((a) => a.id === (props.account.hostId ?? props.account.shareWith))))
const others = computed(() => onPartition(props.account, props.accounts ?? []).filter((a) => a.id !== props.account.id))
const alsoOut = computed(() => others.value.map((a) => a.label).join(', '))
const BLUR_PARTS = [['messages', 'Messages and media'], ['previews', 'Chat list previews'], ['avatars', 'Profile photos'], ['names', 'Names']] as const
const blurLabel = computed(() => (props.account.serviceId === 'whatsapp' ? 'Privacy blur' : 'Blur media until hovered'))
const serviceName = () => presetFor(props.account.serviceId)?.name ?? props.account.custom?.name ?? 'Custom site'
// Network (D63): Direct by default, or one proxy address for this account. A shared login follows its host.
const proxyMode = ref<'direct' | 'proxy'>(props.account.proxy ? 'proxy' : 'direct')
const proxyValue = ref(props.account.proxy ?? '')
const proxyErrorLocal = ref('')
const shownError = computed(() => props.proxyError || proxyErrorLocal.value)
watch(
  () => [props.account.proxy, props.account.proxyUser],
  () => {
    proxyMode.value = props.account.proxy ? 'proxy' : 'direct'
    proxyValue.value = props.account.proxy ?? ''
    proxyErrorLocal.value = ''
  }
)

function chooseDirect() {
  proxyMode.value = 'direct'
  proxyValue.value = ''
  proxyErrorLocal.value = ''
  emit('proxy', '')
}

function saveProxy() {
  const text = proxyValue.value.trim()
  const p = parseProxy(text)
  if (!p.ok) {
    proxyErrorLocal.value = p.error
    return
  }
  proxyErrorLocal.value = ''
  emit('proxy', text)
  // Keep the sign-in out of the field after it is handed to main.
  proxyValue.value = proxyRules(p.value)
}

// Google sign-in (D67): the link lives on the host account; a sharer shows it read-only.
const hostAccount = computed(() => host.value ?? props.account)
const link = computed(() => hostAccount.value.signIn?.google)
const linkLabel = computed(() => (!link.value ? 'Not linked' : link.value === 'none' ? 'This account only' : (props.identities?.find((i) => i.id === link.value)?.label ?? 'Unknown account')))
const picking = ref(false)
const unlinking = ref(false)
const options = computed(() => pickerOptions([...(props.accounts ?? []), props.account], props.identities ?? [], hostAccount.value.id, 'google', (a) => effectiveProxy(a as never, [...(props.accounts ?? []), props.account] as never[])))
function picked(c: { kind: 'identity'; id: string } | { kind: 'new' } | { kind: 'none' } | null) {
  picking.value = false
  if (c) emit('signin', c)
}

function logout() {
  loggedOut.value = true
  emit('logout')
}
</script>

<template>
  <div class="veil" @click.self="emit('done')">
    <div class="glass sheet" role="dialog" :aria-label="`${account.label} settings`">
      <button class="ib x" title="Close (Esc)" aria-label="Close" @click="emit('done')"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
      <div class="sh">
        <span class="av big" :style="{ background: account.colour }">{{ initials(account.label) }}<span class="svc" :style="logoStyle(account.serviceId)"><LogoGlyph :service-id="account.serviceId" :icon="account.custom?.icon" /></span></span>
        <div><h3>{{ account.label }}</h3><div class="hint">{{ serviceName() }} account</div></div>
      </div>
      <div class="lbl">When not in use</div>
      <div class="seg">
        <span v-for="c in SLEEP_CHOICES" :key="c.value" :class="{ sel: c.value === effectiveChoice(account) }" @click="emit('policy', c.value)">{{ c.label }}</span>
      </div>
      <div class="lbl">Network</div>
      <div v-if="!isHost" class="hint follow">Uses the proxy of {{ host?.label ?? 'its shared login' }}</div>
      <template v-else>
        <div class="pseg proxyseg">
          <span :class="{ sel: proxyMode === 'direct' }" @click="chooseDirect">Direct</span>
          <span :class="{ sel: proxyMode === 'proxy' }" @click="proxyMode = 'proxy'; proxyErrorLocal = ''">Proxy</span>
        </div>
        <div v-if="proxyMode === 'proxy'" class="proxyline">
          <input v-model="proxyValue" class="inp proxyinp" placeholder="socks5://host:port" aria-label="Proxy address" @keydown.enter="saveProxy" />
          <button class="btn proxysave" @click="saveProxy">Save</button>
        </div>
        <div v-if="shownError" class="hint warn">{{ shownError }}</div>
        <div v-else-if="account.proxyUser" class="hint">Signs in to the proxy as {{ account.proxyUser }}</div>
      </template>
      <div class="sr mute">
        <span class="t"><b>Mute</b><span>Keep the count, skip pop-ups</span></span>
        <button class="tg" :class="{ on: account.muted }" role="switch" :aria-checked="!!account.muted" aria-label="Mute" @click="emit('mute', !account.muted)"></button>
      </div>
      <div v-if="presetFor(account.serviceId)?.blurMedia" class="sr mute">
        <span class="t"><b>{{ blurLabel }}</b><span>{{ account.serviceId === 'whatsapp' ? 'Chats and messages show when you rest the pointer on them' : 'Photos and video show when you rest the pointer on them' }}</span></span>
        <button class="tg" :class="{ on: account.blurMedia }" role="switch" :aria-checked="!!account.blurMedia" :aria-label="blurLabel" @click="emit('blur', !account.blurMedia)"></button>
      </div>
      <div v-if="presetFor(account.serviceId)?.compactMedia" class="sr mute">
        <span class="t"><b>Compact media</b><span>Smaller feed images, wider feed</span></span>
        <button class="tg" :class="{ on: account.compactMedia !== false }" role="switch" :aria-checked="account.compactMedia !== false" aria-label="Compact media" @click="emit('compact', account.compactMedia === false)"></button>
      </div>
      <div v-if="account.serviceId === 'whatsapp'" class="blurparts">
        <div v-for="[part, label] in BLUR_PARTS" :key="part" class="sr mute sub">
          <span class="t"><b>{{ label }}</b></span>
          <button class="tg" :class="{ on: account.blurParts?.[part] !== false }" role="switch" :aria-checked="account.blurParts?.[part] !== false" :aria-label="label" :data-part="part" :disabled="!account.blurMedia" @click="emit('blurPart', part, account.blurParts?.[part] === false)"></button>
        </div>
      </div>
      <div v-if="presetFor(account.serviceId)?.keepDeleted" class="sr mute">
        <span class="t"><b>Keep deleted messages</b><span>Shows what a message said after it is deleted for everyone. Changing it reloads WhatsApp</span></span>
        <button class="tg" :class="{ on: account.keepDeleted }" role="switch" :aria-checked="!!account.keepDeleted" aria-label="Keep deleted messages" @click="emit('keepDeleted', !account.keepDeleted)"></button>
      </div>
      <div v-if="presetFor(account.serviceId)?.keepDeleted && account.keepDeleted && account.keeperUnavailable" class="hint warn">Deleted-message keeper unavailable (WhatsApp changed)</div>
      <div class="lbl">Google sign-in</div>
      <div class="signin">
        <div class="sr">
          <span class="t"><b class="sv">{{ linkLabel }}</b><span v-if="!isHost">Set on {{ host?.label ?? 'its shared login' }}</span></span>
          <template v-if="isHost">
            <button class="btn edit" @click="picking = true">{{ link ? 'Change...' : 'Link...' }}</button>
            <button v-if="link && link !== 'none'" class="btn unl" @click="unlinking = true">Unlink</button>
            <button v-else-if="link === 'none'" class="btn unl" @click="emit('signin', { kind: 'unlink' })">Reset</button>
          </template>
        </div>
        <div v-if="unlinking" class="confirm">
          <div class="err">Signs this account out of {{ linkLabel }}</div>
          <div class="btns"><button class="btn" @click="unlinking = false">Cancel</button><button class="btn dng" @click="unlinking = false; emit('signin', { kind: 'unlink' })">Unlink</button></div>
        </div>
      </div>
      <SignInPicker v-if="picking" :account="account.label" provider="Google" :options="options" @choose="picked" />
      <div v-if="account.extError" class="hint warn">Extension could not be installed: {{ account.extError }}</div>
      <div v-if="host" class="hint share">Shares login with {{ host.label }}</div>
      <div v-else-if="others.length" class="hint share">Login shared with {{ others.map((a) => a.label).join(', ') }}</div>
      <div v-if="alsoOut" class="hint warn">Also logs out {{ alsoOut }}</div>
      <div v-if="loggedOut" class="hint">Logged out. The account is still here; log in again from its page.</div>
      <div v-if="confirming" class="confirm">
        <div class="err">Remove {{ account.label }}? Its login and saved data are deleted. This cannot be undone.</div>
        <div class="btns"><button class="btn" @click="confirming = false">Cancel</button><button class="btn dng" @click="emit('remove')">Remove</button></div>
      </div>
      <div v-else class="btns">
        <button class="btn dng rm" @click="confirming = true">Remove</button>
        <button class="btn" @click="logout">Log out</button>
        <button class="btn pri" @click="emit('done')">Done</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Network mode (D63): its own class so the sleep choice list keeps its existing shape. */
.pseg { display: flex; padding: 3px; gap: 2px; margin-bottom: 14px; border-radius: 8px; border: 1px solid #ffffff18; overflow: hidden; }
.pseg span { padding: 4px 8px; border-radius: 6px; flex: auto; text-align: center; white-space: nowrap; font-size: 12px; font-weight: 700; color: var(--muted); cursor: pointer; }
.pseg span.sel { background: var(--text); color: var(--win); }
.proxyline { display: flex; gap: 8px; align-items: flex-start; margin-bottom: 8px; }
.proxyline .inp { flex: 1; margin-bottom: 0; }
.proxyline .btn { flex: none; }
</style>
