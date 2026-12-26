<script setup lang="ts">
// A new rescue file (docs/adr/0057), in place of the one before: new recovery codes, and the same master key when this
// account can open it. When Pitrus does not keep that key, the former file gives it. The text of the file stays in a
// variable of this window, never in Vue's state; the window closes once the person says where the file is.
import { computed, ref, useTemplateRef, watch } from "vue";

import type { ErrorCode, KeysOverview } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { type FileDropApi, UiButton, UiCheckbox, UiDialog, UiFileDrop } from "../kit/index.js";
import { newRescueFile } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { state } from "../session.js";
import { downloadText } from "./download.js";
import ErrorMessage from "./ErrorMessage.vue";
import { codesFileOf, type KeptFile, rescueFileOf } from "./rescue-text.js";
import SavedFile from "./SavedFile.vue";

const props = defineProps<{ keys: KeysOverview }>();
const emit = defineEmits<{ made: [] }>();
const open = defineModel<boolean>("open", { required: true });
const { t } = useTexts();
const former = useTemplateRef<FileDropApi>("former");
const busy = ref(false);
const error = ref<ErrorCode>();
const fileName = ref<string>();
const kept = ref(false);
let file: KeptFile | undefined;

const own = computed(() => props.keys.administrators.find(({ id }) => id === state.session?.account.id));
/** What the window says of the master key: it takes the former file, or leaves the key out. */
const note = computed(() => {
  if (props.keys.masterKey === null) return undefined;
  if (!props.keys.masterKey.kept) return "former" as const;
  return own.value?.masterKey === true ? undefined : ("codes" as const);
});

watch(open, () => {
  error.value = undefined;
  fileName.value = undefined;
  kept.value = false;
  file = undefined;
});

function download(): void {
  if (file !== undefined) downloadText(file.name, file.text);
}

async function create(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const { codes, pair } = await newRescueFile(await former.value?.read());
    file =
      pair === undefined
        ? codesFileOf(t, state.session?.account.name ?? "", codes)
        : await rescueFileOf(t, pair, codes);
    fileName.value = file.name;
    download();
    emit("made");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiDialog
    v-model:open="open"
    :title="t('security.newFileTitle')"
    :description="t('security.newFileIntro')"
    :dismissable="fileName === undefined"
  >
    <div class="stack" data-testid="new-rescue-file">
      <template v-if="fileName === undefined">
        <template v-if="note === 'former'">
          <p class="small muted">{{ t("security.newFileFormer") }}</p>
          <UiFileDrop ref="former" :label="t('recover.file.name')" accept=".txt,text/plain" />
        </template>
        <p v-else-if="note === 'codes'" class="small muted">{{ t("security.newFileCodesOnly") }}</p>
      </template>
      <template v-else>
        <SavedFile :name="fileName" @again="download" />
        <UiCheckbox v-model="kept" :label="t('rescueFile.confirm')" />
      </template>
      <ErrorMessage :code="error" />
    </div>
    <template #actions>
      <template v-if="fileName === undefined">
        <UiButton variant="ghost" :disabled="busy" @click="open = false">{{ t("kit.cancel") }}</UiButton>
        <UiButton variant="primary" icon="download" :loading="busy" @click="create">
          {{ t("security.newFileCreate") }}
        </UiButton>
      </template>
      <UiButton v-else variant="primary" :disabled="!kept" @click="open = false">
        {{ t("security.newFileDone") }}
      </UiButton>
    </template>
  </UiDialog>
</template>
