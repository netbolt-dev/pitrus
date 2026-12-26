<script setup lang="ts">
// Setting a TOTP up in three gestures (docs/adr/0057): open the application, give it the secret by its QR code or by
// the key to copy, type the code it shows. The form around it reads the code when it is sent. The secret is shown: it
// is meant to be.
import { computed, useTemplateRef } from "vue";

import type { ErrorCode, NewTotp } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FieldApi, UiCopyValue, UiQrCode, UiTextField } from "../../kit/index.js";
import { isCodeError } from "../code-error.js";
import type { TotpSetupApi } from "../exposed.js";

const props = defineProps<{ totp: NewTotp; error?: ErrorCode | undefined }>();
const { t } = useTexts();
const code = useTemplateRef<FieldApi>("code");
const codeError = computed(() => (isCodeError(props.error) ? t(`errors.${props.error}`) : undefined));

defineExpose({
  read: () => (code.value?.read() ?? "").replace(/\s/gu, ""),
} satisfies TotpSetupApi);
</script>

<template>
  <ol class="totp">
    <li>{{ t("visit.totp.open") }}</li>
    <li>
      <span>{{ t("visit.totp.scan") }}</span>
      <div class="totp__secret">
        <UiQrCode :text="totp.address" :label="t('visit.totp.qr')" />
        <div class="totp__key">
          <span class="small muted" aria-hidden="true">{{ t("visit.totp.key") }}</span>
          <UiCopyValue :value="totp.secret" :label="t('visit.totp.key')" data-testid="totp-secret" />
        </div>
      </div>
    </li>
    <li>
      <span>{{ t("visit.totp.type") }}</span>
      <div class="totp__code">
        <UiTextField
          ref="code"
          :label="t('visit.totp.code')"
          :error="codeError"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="7"
          mono
          required
        />
      </div>
    </li>
  </ol>
</template>

<style scoped>
.totp {
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: totp;
}

.totp > li {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-left: 42px;
  font-size: 15px;
  line-height: 24px;
  counter-increment: totp;
}

.totp > li::before {
  position: absolute;
  top: -2px;
  left: 0;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: var(--text);
  color: var(--bg);
  font-size: 13px;
  line-height: 28px;
  font-weight: 600;
  text-align: center;
  content: counter(totp);
}

.totp__secret {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 20px;
}

.totp__key {
  display: flex;
  flex: 1 1 240px;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.totp__code {
  max-width: 220px;
}
</style>
