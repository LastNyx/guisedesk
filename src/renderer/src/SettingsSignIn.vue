<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

type Row = { id: string; provider: string; label: string; state: 'signed-in' | 'signed-out' }
const props = defineProps<{ accounts?: { id: string; label: string; shareWith?: string; isHost?: boolean; signIn?: { google?: string } }[] }>()
const list = ref<Row[]>([])
const editing = ref<string>()
const draft = ref('')
const removing = ref<string>()
const error = ref('')

onMounted(async () => {
  window.guisedesk.onIdentities?.((l) => (list.value = l as Row[]))
  list.value = (await window.guisedesk.identities?.()) ?? []
})

const linked = (id: string) => (props.accounts ?? []).filter((a) => (a.isHost ?? !a.shareWith) && a.signIn?.google === id)
const count = (id: string) => `${linked(id).length} account${linked(id).length === 1 ? '' : 's'}`
const removeNames = computed(() => (removing.value ? linked(removing.value).map((a) => a.label) : []))
const removeLabel = computed(() => list.value.find((i) => i.id === removing.value)?.label ?? '')

function rename(i: Row) {
  editing.value = i.id
  draft.value = i.label
}
async function saveName() {
  const id = editing.value
  if (!id) return
  editing.value = undefined
  const r = await window.guisedesk.renameIdentity(id, draft.value)
  if ('error' in r) error.value = r.error
}
function again(id: string) {
  window.guisedesk.signInAgain(id)
}
async function doRemove() {
  const id = removing.value
  if (!id) return
  removing.value = undefined
  const r = await window.guisedesk.removeIdentity(id)
  error.value = 'error' in r ? r.error : ''
}
</script>

<template>
  <div class="signins">
    <div v-if="!list.length" class="hint empty">Nothing saved yet. The first Google sign-in in an account asks which Google account to use; accounts that pick the same one share that login.</div>
    <div v-for="i in list" :key="i.id" class="sr idrow">
      <span class="t">
        <input v-if="editing === i.id" v-model="draft" class="inp" aria-label="Sign-in account name" @keydown.enter="saveName" @keydown.esc.stop="editing = undefined" @blur="saveName" />
        <b v-else class="nm">{{ i.label }}</b>
        <span><span class="st" :class="{ out: i.state === 'signed-out' }">{{ i.state === 'signed-out' ? 'Signed out' : 'Signed in' }}</span> · <span class="cnt">{{ count(i.id) }}</span></span>
      </span>
      <button v-if="i.state === 'signed-out'" class="btn again" @click="again(i.id)">Sign in again</button>
      <button class="btn rn" @click="rename(i)">Rename</button>
      <button class="btn dng rm" @click="removing = i.id">Remove</button>
    </div>
    <div v-if="removing" class="confirm">
      <div class="err">Remove {{ removeLabel }}? Its saved login is deleted<template v-if="removeNames.length">, and {{ removeNames.join(', ') }} {{ removeNames.length === 1 ? 'is' : 'are' }} signed out of it</template>. Google itself is not signed out.</div>
      <div class="btns"><button class="btn" @click="removing = undefined">Cancel</button><button class="btn dng" @click="doRemove">Remove</button></div>
    </div>
    <div v-if="error" class="hint warn">{{ error }}</div>
  </div>
</template>

<style scoped>
.st.out { color: var(--accent); }
.nm { overflow-wrap: anywhere; }
.confirm { margin-top: 8px; }
</style>
