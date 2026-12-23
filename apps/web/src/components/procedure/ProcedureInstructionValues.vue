<script setup lang="ts">
// The values and files of the step of manual mode the person applies (docs/adr/0027), under the step: each value to
// copy as it is, a value of several lines as a block; a secret, value or file, shown on request only, after a
// confirmation by the passkey. The agent's environment stays one file (docs/adr/0027).
import { useTexts } from "../../i18n/index.js";
import { UiButton, UiCodeBlock, UiCopyValue, UiProperties, UiProperty } from "../../kit/index.js";
import { useInstruction } from "./instruction-state.js";

const { t } = useTexts();
const { applying, valueLabel, secretOfValue, secretOfFile, reveal } = useInstruction();
</script>

<template>
  <div v-if="applying" class="procedure-values" data-testid="instruction-values" :data-step="applying.step">
    <UiProperties v-if="applying.values.length > 0" class="procedure-values__table">
      <UiProperty v-for="value in applying.values" :key="value.name" :label="valueLabel(value.name)">
        <!-- A value of several lines, such as arguments one per line, is pasted as it is. -->
        <UiCodeBlock
          v-if="(value.value ?? secretOfValue(value.name) ?? '').includes('\n')"
          :code="value.value ?? secretOfValue(value.name) ?? ''"
          :label="valueLabel(value.name)"
          :data-value="value.name"
        />
        <UiCopyValue v-else-if="value.value !== undefined" :value="value.value" :label="valueLabel(value.name)" />
        <UiCopyValue
          v-else-if="secretOfValue(value.name) !== undefined"
          :value="secretOfValue(value.name) ?? ''"
          :label="valueLabel(value.name)"
        />
        <UiButton v-else variant="ghost" size="sm" icon="lock" @click="reveal({ value: value.name })">
          {{ t("instruction.show") }}
        </UiButton>
      </UiProperty>
    </UiProperties>
    <template v-for="file in applying.files" :key="file.index">
      <UiCodeBlock v-if="file.content !== undefined" :code="file.content" :label="file.name" />
      <UiCodeBlock
        v-else-if="secretOfFile(file.index) !== undefined"
        :code="secretOfFile(file.index) ?? ''"
        :label="file.name"
      />
      <UiProperties v-else class="procedure-values__table">
        <UiProperty :label="file.name">
          <UiButton variant="ghost" size="sm" icon="lock" @click="reveal({ file: file.index })">
            {{ t("instruction.show") }}
          </UiButton>
        </UiProperty>
      </UiProperties>
    </template>
  </div>
</template>

<style scoped>
.procedure-values {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.procedure-values__table {
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
</style>
