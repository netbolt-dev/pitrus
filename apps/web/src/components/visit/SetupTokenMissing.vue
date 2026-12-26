<script setup lang="ts">
// The server has no setup token (docs/architecture.md, section 6): nobody can create the first account, and what to do
// is said before anything is typed.
import { computed } from "vue";

import { UiBanner, UiText } from "../../kit/index.js";
import { state } from "../../session.js";

const missing = computed(() => state.status !== undefined && !state.status.setupTokenConfigured);
/** The variable of the service that holds the setup token: a name, the same in every language. */
const TOKEN_VARIABLE = "PITRUS_SETUP_TOKEN";
</script>

<template>
  <UiBanner v-if="missing" tone="err" data-testid="setup-token-missing">
    <UiText text="setup.tokenMissing">
      <template #variable
        ><code class="mono">{{ TOKEN_VARIABLE }}</code></template
      >
    </UiText>
  </UiBanner>
</template>
