<script setup lang="ts">
// The restore in four steps, beside its carousel: one slide per step, each the screen of the interface as it shows at
// that step, taken by `pnpm screenshots`. The steps run above the slides, or in a column beside them where the width
// allows, so that the screen shows large. It turns on its own every seven seconds, in fades, while its slides are seen,
// while its tab is shown, and while no pointer rests on it nor focus is in it; a bar on the lit step shows the time
// left, and a line under the steps says how to stop it. A step chosen, its card clicked or its number touched, stops
// it for the rest of the visit: the person has taken the lead, and this is how anyone, on a touch screen too, stops it
// (WCAG 2.2.2). For whoever asks for less motion it starts stopped, without fades. The cards carry the steps alone:
// the slides add the screens. On a narrow screen each slide shows the part of its screen that matters, large enough to
// read. The other slides' pictures are fetched only once the carousel is seen or reached, never by a visit that stops
// above it.
import { useData } from "vitepress";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import SIZES from "../../screens.json";
import { SCREEN_LANGUAGES, type ScreenName } from "../../site.ts";
import { FOCUS_RATIO, type Focus, INTERVAL, slideAfter, SLIDES } from "../restore-carousel.ts";
import { useLanguage, useTexts } from "../texts.ts";
import RestoreSteps from "./RestoreSteps.vue";

const language = useLanguage();
const { isDark } = useData();
const t = useTexts();
const screenLanguage = computed(() => SCREEN_LANGUAGES.find((code) => code === language.value) ?? "en");

const sizes: Record<string, { width: number; height: number } | undefined> = SIZES;
const sizeOf = (screen: ScreenName): { width: number; height: number } => sizes[screen] ?? { width: 1048, height: 540 };
/** The slides' width over their height, the same for the four. */
const ratio = sizeOf("restore").width / sizeOf("restore").height;
const source = (screen: ScreenName, theme: string): string =>
  `/screens/${screen}-${screenLanguage.value}-${theme}.webp`;

/** The part of a slide that matters on a narrow screen, as fractions of its picture, for its style. */
function focusStyle(screen: ScreenName, focus: Focus): Record<string, string> {
  const { width, height } = sizeOf(screen);
  return {
    "--focus-x": String(focus.x / width),
    "--focus-y": String(focus.y / height),
    "--focus-width": String(focus.width / width),
  };
}

const current = ref(0);
const mounted = ref(false);
const seen = ref(false);
const tabShown = ref(true);
/** Stopped for the rest of the visit: a step chosen, or less motion asked for. */
const stopped = ref(false);
const hovered = ref(false);
const focused = ref(false);
/**
 * Whether the other slides have their pictures: once the slides were seen (the first turn comes a whole interval
 * later, long enough to fetch them), or the pointer or the focus reached the carousel, before a step is chosen.
 */
const revealed = ref(false);
const playing = computed(
  () => mounted.value && seen.value && tabShown.value && !stopped.value && !hovered.value && !focused.value,
);

/**
 * The theme of the slides' pictures once the page runs: the visitor's, the one picture fetched per slide. Before, the
 * first slide alone has its picture, in a <picture> that the browser fetches in the system's theme only.
 */
const theme = computed(() => (isDark.value ? "dark" : "light"));

let timer: ReturnType<typeof setTimeout> | undefined;

/** Counts a whole interval again from now, while the carousel turns. */
function schedule(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!playing.value) return;
  timer = setTimeout(() => {
    current.value = slideAfter(current.value, 1);
    schedule();
  }, INTERVAL);
}

/** Shows the step the person chose, and leaves the carousel on it. */
function choose(index: number): void {
  revealed.value = true;
  current.value = slideAfter(index, 0);
  stopped.value = true;
}

watch(playing, schedule);
watch([seen, hovered, focused], () => {
  if (seen.value || hovered.value || focused.value) revealed.value = true;
});

const region = ref<HTMLElement | null>(null);
const slides = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | undefined;
let motion: MediaQueryList | undefined;
const onMotion = (): void => {
  if (motion?.matches === true) stopped.value = true;
};
const onVisibility = (): void => {
  tabShown.value = document.visibilityState === "visible";
};
const onPointer = (event: PointerEvent, inside: boolean): void => {
  if (event.pointerType === "mouse") hovered.value = inside;
};
const onFocusOut = (event: FocusEvent): void => {
  const next = event.relatedTarget;
  focused.value = next instanceof Node && region.value?.contains(next) === true;
};

onMounted(() => {
  motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  onMotion();
  motion.addEventListener("change", onMotion);
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();
  // Seen once most of the slides show: the cards alone, above them, do not start it.
  observer = new IntersectionObserver(
    (entries) => {
      seen.value = entries.some((entry) => entry.isIntersecting);
    },
    { threshold: 0.6 },
  );
  if (slides.value !== null) observer.observe(slides.value);
  mounted.value = true;
});

onBeforeUnmount(() => {
  clearTimeout(timer);
  observer?.disconnect();
  motion?.removeEventListener("change", onMotion);
  document.removeEventListener("visibilitychange", onVisibility);
});
</script>

<template>
  <section
    ref="region"
    class="restore-carousel"
    :aria-roledescription="t.carousel.carousel"
    :aria-label="t.carousel.label"
    :data-playing="playing ? 'true' : 'false'"
    :data-slide="current"
    @pointerenter="onPointer($event, true)"
    @pointerleave="onPointer($event, false)"
    @focusin="focused = true"
    @focusout="onFocusOut"
  >
    <div class="layout" :style="{ '--slide-ratio': String(ratio), '--focus-ratio': String(FOCUS_RATIO) }">
      <div class="steps">
        <RestoreSteps :active="current" :progress="playing ? INTERVAL : undefined" selectable @select="choose" />
        <p class="hint" :class="{ shown: mounted && !stopped }">{{ t.carousel.hint }}</p>
      </div>
      <div class="viewer">
        <div ref="slides" class="slides" :aria-live="playing ? 'off' : 'polite'">
          <div
            v-for="(slide, index) in SLIDES"
            :key="slide.screen"
            class="slide"
            :class="{ current: index === current, fade: slide.focus.fade === true }"
            :style="focusStyle(slide.screen, slide.focus)"
            role="group"
            :aria-roledescription="t.carousel.slide"
            :aria-label="`${String(index + 1)}. ${t.restoreSteps.steps[index]?.title ?? ''}`"
            :aria-hidden="index === current ? undefined : 'true'"
            :data-screen="slide.screen"
          >
            <img
              v-if="mounted && (index === current || revealed)"
              :class="`slide-${theme}`"
              :src="source(slide.screen, theme)"
              :alt="t.screens[slide.screen]"
              :lang="screenLanguage"
              :width="sizeOf(slide.screen).width"
              :height="sizeOf(slide.screen).height"
            />
            <picture v-else-if="index === 0">
              <source :srcset="source(slide.screen, 'dark')" media="(prefers-color-scheme: dark)" />
              <img
                class="slide-system"
                :src="source(slide.screen, 'light')"
                :alt="t.screens[slide.screen]"
                :lang="screenLanguage"
                :width="sizeOf(slide.screen).width"
                :height="sizeOf(slide.screen).height"
                loading="eager"
              />
            </picture>
          </div>
        </div>
        <p class="caption">
          <span class="real-time" :class="{ shown: SLIDES[current]?.realTime === true }">{{
            t.carousel.realTime
          }}</span>
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.restore-carousel {
  container: carousel / inline-size;
  margin: 28px 0;
}

.restore-carousel :deep(.restore-steps) {
  margin: 0;
}

/*
 * Above the slides, the steps take the width; the slides as large as the window lets the section's heading, the
 * steps, the line under them, the whole slide and the line under it show together: 410 px of the window's height go to
 * the site's bar, the heading, the steps and the two lines, the rest to the slide, up to its own
 * size, 1048 px, where its text reads as in the interface. The pictures, at twice the pixels, stay sharp.
 */
.viewer {
  max-width: clamp(560px, calc((100svh - 410px) * var(--slide-ratio)), 1048px);
  margin: 0 auto;
}

/* Beside the slides from 880 px: the steps in a column, the slides in the rest, as high as the window lets them. */
@container carousel (min-width: 880px) {
  .layout {
    display: grid;
    grid-template-columns: 296px minmax(0, 1fr);
    column-gap: 24px;
    align-items: start;
  }

  .viewer {
    max-width: min(100%, calc((100svh - 200px) * var(--slide-ratio)));
    margin: 0;
  }
}

/* The slides stacked in one cell: the box takes their one size, and the one shown fades in over the one it replaces. */
.slides {
  display: grid;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--bg);
}

.slide {
  grid-area: 1 / 1;
  opacity: 0;
  transition: opacity 0s linear 0.3s;
}

.slide.current {
  z-index: 1;
  opacity: 1;
  transition: opacity 0.3s ease;
}

.slide picture {
  display: contents;
}

.slide img {
  display: block;
  width: 100%;
  max-width: none;
  height: auto;
  margin: 0;
}

/*
 * On a narrow screen, a box five fourths as high as wide, and in it the part of the slide that matters, as wide as the
 * box: the picture scaled so that the focus fills the width, and moved so that the focus starts at the box's corner.
 * Where its sides cut through text, they fade out, so that the cut reads as a crop.
 */
@container carousel (max-width: 639.98px) {
  /*
   * No wider than 420 px: from 480 px the box would outgrow the desktop's slide, its focus drawn larger than its
   * picture's pixels, and blurred.
   */
  .viewer {
    max-width: 420px;
  }

  .slides {
    grid-template: 100% / 100%;
    aspect-ratio: 1 / var(--focus-ratio);
  }

  .slide {
    position: relative;
    overflow: hidden;
  }

  .slide.fade {
    mask-image: linear-gradient(to right, transparent, #000 20px, #000 calc(100% - 20px), transparent);
  }

  .slide img {
    position: absolute;
    top: 0;
    left: 0;
    width: calc(100% / var(--focus-width));
    transform: translate(calc(var(--focus-x) * -100%), calc(var(--focus-y) * -100%));
  }
}

/* The lines under the steps and under the slides keep their place, so that the page does not move. */
.hint,
.caption {
  min-height: 20px;
  margin: 10px 0 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 20px;
}

.hint {
  margin-bottom: 16px;
}

.hint,
.real-time {
  visibility: hidden;
  opacity: 0;
  transition:
    opacity 0.3s ease,
    visibility 0.3s;
}

.hint.shown,
.real-time.shown {
  visibility: visible;
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .slide,
  .slide.current,
  .hint,
  .real-time {
    transition: none;
  }

  /* The carousel starts stopped, and never turns on its own: no line says how to stop it, nor keeps its place. */
  .hint {
    display: none;
  }

  .steps {
    padding-bottom: 16px;
  }
}
</style>
