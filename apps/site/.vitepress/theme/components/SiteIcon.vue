<script setup lang="ts">
// The icons of the site's diagrams and comparison, drawn with lines in the current colour, 24 by 24. Decorative: the
// text beside each says what it means, so it is hidden from assistive technologies.
export type IconName =
  | "database"
  | "restored"
  | "stream"
  | "bucket"
  | "lock"
  | "browser"
  | "clock"
  | "check"
  | "tick"
  | "switch"
  | "terminal"
  | "image"
  | "key"
  | "plug"
  | "bell"
  | "expand";

defineProps<{ name: IconName; size?: number }>();
</script>

<template>
  <svg
    class="site-icon"
    :width="size ?? 24"
    :height="size ?? 24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="name === 'database' || name === 'restored'">
      <ellipse cx="11" cy="5" rx="7" ry="2.6" />
      <path d="M4 5v13c0 1.4 3.1 2.6 7 2.6M18 5v6" />
      <path d="M4 11.5c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" />
      <template v-if="name === 'restored'">
        <circle cx="17.5" cy="17.5" r="4.5" />
        <path d="M17.5 15.4v2.3l1.5 1" />
      </template>
      <path v-else d="M18 11v7c0 1.4-3.1 2.6-7 2.6" />
    </template>
    <path v-else-if="name === 'stream'" d="M3 12h3.5l2.2-6 4.6 12 2.2-6H21" />
    <template v-else-if="name === 'bucket'">
      <ellipse cx="12" cy="6" rx="8" ry="2.6" />
      <path d="M4 6l1.8 12.4c.2 1.5 2.9 2.6 6.2 2.6s6-1.1 6.2-2.6L20 6" />
    </template>
    <template v-else-if="name === 'lock'">
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3M12 14.5v2.5" />
    </template>
    <template v-else-if="name === 'browser'">
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M3 9h18M6 6.8h.01M8.5 6.8h.01" />
    </template>
    <template v-else-if="name === 'clock'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </template>
    <template v-else-if="name === 'check'">
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5M8.5 11l1.8 1.8 3.4-3.6" />
    </template>
    <path v-else-if="name === 'tick'" d="M5 12.5l4.5 4.5L19 7.5" />
    <template v-else-if="name === 'switch'">
      <path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5" />
    </template>
    <template v-else-if="name === 'terminal'">
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M7 10l3 2.5L7 15M12.5 15H17" />
    </template>
    <template v-else-if="name === 'image'">
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
      <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
    </template>
    <template v-else-if="name === 'key'">
      <circle cx="8" cy="15" r="4.5" />
      <path d="M11.2 11.8L19 4M16 7l2.5 2.5M14 9l2 2" />
    </template>
    <template v-else-if="name === 'plug'">
      <path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4" />
    </template>
    <template v-else-if="name === 'bell'">
      <path d="M6 9.5a6 6 0 0 1 12 0c0 4.6 1.6 6.5 2 7H4c.4-.5 2-2.4 2-7z" />
      <path d="M10 20a2.2 2.2 0 0 0 4 0" />
    </template>
    <path v-else-if="name === 'expand'" d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
  </svg>
</template>

<style scoped>
.site-icon {
  flex: none;
}
</style>
