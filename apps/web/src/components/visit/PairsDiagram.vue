<script setup lang="ts">
// What each thing serves, in pairs, an arrow between the two (docs/adr/0057): the parts of the rescue file and what
// each repairs, a passkey and a password and what each opens. `frame` holds the left side together under a name, as
// the content of one file. The arrow is drawn for the eye: the pair reads in order without it.
import { type IconName, UiIcon } from "../../kit/index.js";

interface PairPart {
  readonly title: string;
  readonly text?: string;
  readonly icon?: IconName;
  /** What is made already, or what this page makes. */
  readonly look?: "done" | "here";
}
defineProps<{ pairs: readonly { readonly from: PairPart; readonly to: PairPart }[]; frame?: string | undefined }>();
</script>

<template>
  <div :class="['pairs', { 'pairs--framed': frame !== undefined }]">
    <p v-if="frame !== undefined" class="pairs__frame">{{ frame }}</p>
    <ul class="pairs__list">
      <li v-for="pair in pairs" :key="pair.from.title" class="pairs__pair">
        <template v-for="(part, index) in [pair.from, pair.to]" :key="index">
          <span v-if="index === 1" class="pairs__arrow" aria-hidden="true" />
          <span :class="['pairs__part', part.look && `pairs__part--${part.look}`]">
            <UiIcon v-if="part.icon" :name="part.icon" :size="20" class="pairs__icon" />
            <span class="pairs__words">
              <span class="pairs__title">{{ part.title }}</span>
              <span v-if="part.text" class="pairs__text">{{ part.text }}</span>
            </span>
          </span>
        </template>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.pairs {
  position: relative;
}

.pairs__list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.pairs__pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 56px minmax(0, 1fr);
  align-items: stretch;
  gap: 8px;
}

.pairs__part {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  padding: 10px 14px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface);
}

.pairs__part--done {
  border-color: var(--text);
}

.pairs__part--here {
  border: 2px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, var(--surface));
}

.pairs__icon {
  flex: none;
  color: var(--accent-text);
}

.pairs__words {
  display: flex;
  flex-direction: column;
  min-width: 0;
  font-size: 14px;
  line-height: 20px;
}

.pairs__title {
  font-weight: 600;
}

.pairs__text {
  color: var(--muted);
}

.pairs__part--done .pairs__text {
  color: var(--ok);
}

.pairs__part--here .pairs__text {
  color: var(--accent-text);
}

.pairs__arrow {
  align-self: center;
  height: 10px;
  background: var(--subtle);
  clip-path: polygon(
    0 4px,
    calc(100% - 7px) 4px,
    calc(100% - 7px) 0,
    100% 5px,
    calc(100% - 7px) 10px,
    calc(100% - 7px) 6px,
    0 6px
  );
}

/* The frame stands behind the left side of every pair, the name of what holds them at its top. */
.pairs--framed {
  padding: 48px 0 16px 16px;
}

.pairs--framed::before {
  position: absolute;
  inset: 0 calc(50% + 12px) 0 0;
  border: 2px solid var(--accent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent) 9%, var(--surface));
  content: "";
}

.pairs__frame {
  position: absolute;
  top: 14px;
  left: 18px;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}

@media (width <= 760px) {
  .pairs__pair {
    grid-template-columns: minmax(0, 1fr) 24px minmax(0, 1fr);
    gap: 4px;
  }

  .pairs__part {
    padding: 8px 10px;
  }

  .pairs__icon {
    display: none;
  }

  .pairs--framed {
    padding-left: 10px;
  }

  .pairs--framed::before {
    inset: 0 calc(50% + 3px) 0 0;
  }

  .pairs__frame {
    left: 12px;
  }
}
</style>
