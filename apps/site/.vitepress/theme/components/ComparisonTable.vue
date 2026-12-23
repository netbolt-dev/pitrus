<script setup lang="ts">
// The comparison at a glance: the tools in columns, Pitrus first and quietly marked, the criteria in rows, grouped.
// Each cell is a mark of its own shape (yes, partial, no, not documented), never a colour alone, with its value in
// text for assistive technologies and a short note under it where the answer needs one. Under the table, the source
// of every cell, by tool. On a narrow screen the table scrolls sideways, its column of criteria held in place, part of
// the next tool showing and the box's edge fading while more is to its right. Where it fits, the page scrolls it, and
// the row of the tools' names stays under the site's bar.
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import {
  CELLS,
  type CellValue,
  GROUPS,
  type GroupId,
  nameParts,
  SOURCES_READ,
  TOOL_NAMES,
  TOOLS,
  type ToolId,
} from "../comparison.ts";
import { format } from "../../i18n/index.ts";
import { useLanguage, useLocalePath, useTexts } from "../texts.ts";

const t = useTexts();
const language = useLanguage();
const localePath = useLocalePath();
const c = computed(() => t.value.comparison);

const groups = Object.entries(GROUPS) as [GroupId, readonly (keyof typeof CELLS)[]][];
const VALUES: readonly CellValue[] = ["yes", "partial", "no", "unknown"];

function toolName(tool: ToolId): string {
  return tool === "dokploy" ? c.value.dokploy : TOOL_NAMES[tool];
}

function noteOf(row: string, tool: ToolId): string | undefined {
  return c.value.notes[`${row}.${tool}`];
}

/** A source of the site itself takes the page's language; the others are the tools' own pages. */
function href(source: string): string {
  return source.startsWith("/") ? localePath(source.slice(1)) : source;
}

/** The dates the cells' sources were read, the earliest and the latest. */
const READ_DATES = Object.values(CELLS)
  .flatMap((tools) => Object.values(tools).map((cell) => cell.read ?? SOURCES_READ))
  .sort();

const scroller = ref<HTMLElement | null>(null);
/** Whether the table goes on to the right of what its box shows. */
const more = ref(false);
/**
 * Whether the box scrolls at all: only then is it a region the keyboard reaches and scrolls, named for whoever lands
 * on it. Where the table fits, from 768 px, a focus there would ring an empty box. Until the page runs and measures
 * it, the box counts as scrolling, as it does on a phone.
 */
const scrollable = ref(true);
function measure(): void {
  const box = scroller.value;
  more.value = box !== null && box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
  scrollable.value = box !== null && box.scrollWidth > box.clientWidth + 1;
}
onMounted(() => {
  measure();
  window.addEventListener("resize", measure);
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", measure);
});

/** The line that opens the sources: the one date they were read on, or the first and the last. */
const sourcesLine = computed(() => {
  const date = (iso: string): string =>
    new Intl.DateTimeFormat(language.value, { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso));
  const first = READ_DATES[0] ?? SOURCES_READ;
  const last = READ_DATES.at(-1) ?? SOURCES_READ;
  return first === last
    ? format(c.value.sources, { date: date(first) })
    : format(c.value.sourcesBetween, { first: date(first), last: date(last) });
});
</script>

<template>
  <div class="comparison">
    <ul class="legend">
      <li v-for="value in VALUES" :key="value">
        <span :class="['mark', value]" aria-hidden="true">
          <svg viewBox="0 0 20 20" focusable="false">
            <template v-if="value === 'yes'">
              <circle cx="10" cy="10" r="9" />
              <path d="M6 10.4l2.6 2.6L14 7.6" />
            </template>
            <template v-else-if="value === 'partial'">
              <circle cx="10" cy="10" r="8.2" />
              <path d="M10 1.8a8.2 8.2 0 0 1 0 16.4z" class="half" />
            </template>
            <template v-else-if="value === 'no'">
              <circle cx="10" cy="10" r="8.2" />
              <path d="M7 7l6 6M13 7l-6 6" />
            </template>
            <path v-else d="M6 10h8" />
          </svg>
        </span>
        {{ c.values[value] }}
      </li>
    </ul>
    <div
      ref="scroller"
      class="scroll"
      :class="{ more }"
      :role="scrollable ? 'region' : undefined"
      :aria-label="scrollable ? c.caption : undefined"
      :tabindex="scrollable ? 0 : undefined"
      @scroll.passive="measure"
    >
      <table>
        <caption class="visually-hidden">
          {{
            c.caption
          }}
        </caption>
        <colgroup>
          <col class="criteria" />
          <col v-for="tool in TOOLS" :key="tool" :class="{ ours: tool === 'pitrus' }" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" class="criterion">{{ c.criterion }}</th>
            <th v-for="tool in TOOLS" :key="tool" scope="col" :class="{ ours: tool === 'pitrus' }">
              <span class="tool">{{ toolName(tool) }}</span>
              <span v-if="tool === 'pitrus'" class="badge">{{ c.highlight }}</span>
            </th>
          </tr>
        </thead>
        <tbody v-for="[group, rows] in groups" :key="group">
          <tr class="group">
            <th scope="colgroup" :colspan="TOOLS.length + 1">
              <span>{{ c.groups[group] }}</span>
            </th>
          </tr>
          <tr v-for="row in rows" :key="row">
            <th scope="row" class="criterion">
              <template v-for="(part, index) in nameParts(c.rows[row])" :key="index"
                ><span v-if="part.name" class="name">{{ part.text }}</span
                ><template v-else>{{ part.text }}</template></template
              >
            </th>
            <td v-for="tool in TOOLS" :key="tool" :class="{ ours: tool === 'pitrus' }">
              <span :class="['mark', CELLS[row][tool].value]">
                <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                  <template v-if="CELLS[row][tool].value === 'yes'">
                    <circle cx="10" cy="10" r="9" />
                    <path d="M6 10.4l2.6 2.6L14 7.6" />
                  </template>
                  <template v-else-if="CELLS[row][tool].value === 'partial'">
                    <circle cx="10" cy="10" r="8.2" />
                    <path d="M10 1.8a8.2 8.2 0 0 1 0 16.4z" class="half" />
                  </template>
                  <template v-else-if="CELLS[row][tool].value === 'no'">
                    <circle cx="10" cy="10" r="8.2" />
                    <path d="M7 7l6 6M13 7l-6 6" />
                  </template>
                  <path v-else d="M6 10h8" />
                </svg>
                <span class="visually-hidden">{{ c.values[CELLS[row][tool].value] }}</span>
              </span>
              <span v-if="noteOf(row, tool)" class="note"
                ><template v-for="(part, index) in nameParts(noteOf(row, tool) ?? '')" :key="index"
                  ><span v-if="part.name" class="name">{{ part.text }}</span
                  ><template v-else>{{ part.text }}</template></template
                ></span
              >
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <details class="sources">
      <summary>{{ sourcesLine }}</summary>
      <div v-for="tool in TOOLS" :key="tool">
        <h3>{{ toolName(tool) }}</h3>
        <ul>
          <template v-for="[group, rows] in groups" :key="group">
            <li v-for="row in rows" :key="row">
              {{ c.rows[row] }}: {{ c.values[CELLS[row][tool].value]
              }}<template v-if="noteOf(row, tool)">, {{ noteOf(row, tool) }}</template
              >.
              <a v-if="CELLS[row][tool].source" :href="href(CELLS[row][tool].source)">{{ c.source }}</a>
            </li>
          </template>
        </ul>
      </div>
    </details>
  </div>
</template>

<style scoped>
.comparison {
  margin: 24px 0;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 20px;
  margin: 0 0 12px;
  padding: 0;
  color: var(--muted);
  font-size: 13px;
  list-style: none;
}

.legend li {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0;
}

.scroll {
  position: relative;
  overflow-x: auto;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
}

.scroll:focus-visible {
  outline: 2px solid var(--accent-text);
  outline-offset: 2px;
}

/* VitePress styles every table of a page: the comparison takes its own look. */
table {
  display: table;
  width: 100%;
  min-width: 46rem;
  margin: 0;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
}

col.criteria {
  width: 13.5rem;
}

/*
 * Pitrus's column holds its badge on one line in every language, "Hecho para Dokploy" the longest. Below 960 px,
 * where the column is narrower, the badge is a line of text in the accent, on two lines where it needs them.
 */
col.ours {
  width: 9rem;
}

tr {
  border: 0;
  background: none;
}

tr:nth-child(2n) {
  background: none;
}

th,
td {
  padding: 10px 8px;
  border: 0;
  border-bottom: 1px solid var(--line);
  background: var(--bg);
  font-size: 13px;
  line-height: 18px;
  text-align: center;
  vertical-align: top;
}

thead th {
  vertical-align: bottom;
  font-size: 14px;
}

.criterion {
  position: sticky;
  left: 0;
  z-index: 1;
  border-right: 1px solid var(--line);
  font-weight: 500;
  text-align: left;
}

.ours {
  background: color-mix(in srgb, var(--accent) 7%, var(--bg));
}

thead th.ours {
  border-top: 3px solid var(--accent);
}

.tool {
  display: block;
  font-weight: 600;
}

.badge {
  display: inline-block;
  margin-top: 4px;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: var(--on-accent);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
}

.group th {
  padding: 16px 8px 6px;
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-align: left;
  text-transform: uppercase;
}

/* The label of a group stays in view while the table scrolls sideways. */
.group th span {
  position: sticky;
  left: 8px;
}

.mark {
  display: inline-flex;
  justify-content: center;
}

.mark svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.mark.yes svg {
  stroke: var(--ok);
}

.mark.yes circle {
  fill: var(--ok);
}

.mark.yes path {
  stroke: var(--bg);
  stroke-width: 2;
}

.mark.partial svg {
  stroke: var(--warn);
}

.mark.partial .half {
  fill: var(--warn);
  stroke: none;
}

.mark.no svg {
  stroke: var(--err);
}

.mark.unknown svg {
  stroke: var(--subtle);
  stroke-width: 2;
}

/* A word longer than its column breaks rather than run over the next cell. */
.criterion,
.note {
  overflow-wrap: break-word;
}

/* The name of a tool or a product stays whole: no column is narrower than the longest, TimescaleDB or WarehousePG. */
.name {
  white-space: nowrap;
}

.note {
  display: block;
  margin-top: 4px;
  color: var(--muted);
  font-size: 12px;
  line-height: 16px;
}

/*
 * Below 960 px, where the page's column is about 700 px wide from 768 px, the table fits it whole, Barman's column
 * included: a narrower table, its criteria and Pitrus's column narrower, its cells closer to their edges, and each
 * tool's column still as wide as the longest name, pgBackRest.
 */
@media (max-width: 959px) {
  table {
    min-width: 43rem;
  }

  col.criteria {
    width: 8rem;
  }

  col.ours {
    width: 6rem;
  }

  th,
  td {
    padding-inline: 6px;
  }

  .badge {
    display: block;
    padding: 0;
    background: none;
    color: var(--accent-text);
    line-height: 14px;
    text-wrap: balance;
  }
}

/*
 * On a narrow screen, a narrower column of criteria, so that a tool and part of the next show beside it; each tool's
 * column as wide as the longest name of its notes, WarehousePG.
 */
@media (max-width: 639px) {
  table {
    min-width: 41.5rem;
  }

  col.criteria {
    width: 7rem;
  }

  col.ours {
    width: 6rem;
  }

  th,
  td {
    padding: 8px 6px;
  }
}

/* While more of the table is to the right of its box, the box's edge fades. */
.scroll.more {
  mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent);
}

/*
 * Where the table fits, from 960 px, the page scrolls it rather than a box: the row of the tools' names then stays
 * under the site's bar, so that each column keeps its name down the long table, a stronger line under it marking where
 * the rows slide under.
 */
@media (min-width: 960px) {
  .scroll {
    overflow: visible;
    border: 0;
    border-block: 1px solid var(--line-strong);
    border-radius: 0;
  }

  thead th {
    position: sticky;
    top: var(--vp-nav-height);
    z-index: 2;
    border-bottom-color: var(--line-strong);
    background: var(--surface);
  }

  thead th.criterion {
    z-index: 3;
  }

  thead th.ours {
    background: color-mix(in srgb, var(--accent) 7%, var(--surface));
  }
}

/* Where the table just fits, narrower criteria leave the names room, on a system that draws the font wider too. */
@media (min-width: 960px) and (max-width: 1023.98px) {
  col.criteria {
    width: 11.5rem;
  }
}

.sources {
  margin-top: 12px;
  font-size: 14px;
}

.sources summary {
  color: var(--muted);
  cursor: pointer;
}

/* A heading of the page's outline in rank, under the section's h2; the look of a small heading. */
.sources h3 {
  margin: 16px 0 4px;
  font-size: 14px;
  line-height: 24px;
  letter-spacing: -0.01em;
}

.sources ul {
  margin: 0;
}

.sources li {
  margin: 2px 0;
  line-height: 20px;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
