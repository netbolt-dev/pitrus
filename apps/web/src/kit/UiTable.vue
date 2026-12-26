<script setup lang="ts" generic="Row">
// Table. Rule: no card around it. One sorts by the header; the row opens the object (a link in its first cell); one
// action at most is visible at the right, the others in a UiMenu. "Show more" rather than page numbers. Cells are the
// "cell-<key>" slots, which receive the row; without one, the value of the row at that key.
// `framed` puts it in a card, only where a summary of the page shows several tables one under the other (the
// overview). `groupOf` heads each run of rows of the same group with a line of its own (the "group" slot: the server
// of the databases below, the day of the entries below). `opened` unfolds a row onto its detail, the "detail" slot,
// under it at full width: the row carries the button that opens it, with aria-expanded. The "footer" slot closes the
// card, such as a legend. `stacked`, for cells that hold sentences rather than data: on a phone, each row becomes a
// block, the label of each column above its sentence. Patterns: Linear, Vercel, WAI-ARIA APG Table, Atlassian Statuspage.
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import type { TableColumn, TableSort } from "./types.js";
import UiButton from "./UiButton.vue";
import UiIcon from "./UiIcon.vue";

defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    caption: string;
    columns: TableColumn[];
    rows: Row[];
    rowKey: (row: Row) => string;
    /** There are more rows to load: "Show more" emits "more". */
    more?: boolean;
    busy?: boolean;
    /** Data attributes of each row, such as the kind of an entry, which tests and styles read. */
    rowAttributes?: (row: Row) => Record<`data-${string}`, string>;
    framed?: boolean;
    stacked?: boolean;
    /** The group of a row: a line heads each run of rows of one group. */
    groupOf?: ((row: Row) => string) | undefined;
    /** Whether a row shows its detail under it. */
    opened?: ((row: Row) => boolean) | undefined;
    /** The text of "Show more", when it says what it loads. */
    moreLabel?: string | undefined;
  }>(),
  { rowAttributes: () => ({}), groupOf: undefined, opened: undefined, moreLabel: undefined },
);
const emit = defineEmits<{ more: [] }>();
const sort = defineModel<TableSort | undefined>("sort");
const { t } = useTexts();

/** The text of a cell: a value a row holds, written plainly; anything else is left to the cell's slot. */
function value(row: Row, key: string): string {
  const field = (row as Record<string, unknown>)[key];
  if (
    typeof field === "string" ||
    typeof field === "number" ||
    typeof field === "bigint" ||
    typeof field === "boolean"
  ) {
    return String(field);
  }
  return field instanceof Date ? field.toISOString() : "";
}

const sorted = computed(() => {
  const current = sort.value;
  if (current === undefined) {
    return props.rows;
  }
  const factor = current.direction === "ascending" ? 1 : -1;
  return [...props.rows].sort((a, b) => {
    const left = value(a, current.key);
    const right = value(b, current.key);
    return left.localeCompare(right, undefined, { numeric: true }) * factor;
  });
});

/** The rows, each with the group it opens when it is the first of its run. */
const lines = computed(() =>
  sorted.value.map((row, index) => {
    const group = props.groupOf?.(row);
    const previous = index === 0 ? undefined : sorted.value[index - 1];
    const starts = group !== undefined && (previous === undefined || props.groupOf?.(previous) !== group);
    return { row, group: starts ? group : undefined };
  }),
);

function toggle(key: string): void {
  sort.value = {
    key,
    direction: sort.value?.key === key && sort.value.direction === "ascending" ? "descending" : "ascending",
  };
}

const ariaSort = (key: string) =>
  sort.value?.key === key
    ? sort.value.direction
    : props.columns.find((column) => column.key === key)?.sortable
      ? "none"
      : undefined;
</script>

<template>
  <div :class="['ui-table-wrap', { 'ui-table-wrap--framed': framed }]">
    <table :class="['ui-table', { 'ui-table--framed': framed, 'ui-table--stacked': stacked }]" v-bind="$attrs">
      <caption class="visually-hidden">
        {{
          caption
        }}
      </caption>
      <thead>
        <tr>
          <th
            v-for="column in columns"
            :key="column.key"
            scope="col"
            :aria-sort="ariaSort(column.key)"
            :class="{ 'ui-table__end': column.align === 'end' }"
          >
            <button v-if="column.sortable" type="button" class="ui-table__sort" @click="toggle(column.key)">
              {{ column.label }}
              <UiIcon
                :name="sort?.key === column.key && sort.direction === 'descending' ? 'chevronDown' : 'chevronUpDown'"
                :size="12"
              />
            </button>
            <span v-else :class="{ 'visually-hidden': column.hideLabel }">{{ column.label }}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <template v-for="line in lines" :key="rowKey(line.row)">
          <tr v-if="line.group !== undefined" class="ui-table__group">
            <th :colspan="columns.length" scope="colgroup">
              <slot name="group" :group="line.group" :row="line.row">{{ line.group }}</slot>
            </th>
          </tr>
          <tr v-bind="rowAttributes(line.row)" :class="{ 'ui-table__row--opened': opened?.(line.row) }">
            <td
              v-for="column in columns"
              :key="column.key"
              :class="{ mono: column.mono, 'ui-table__end': column.align === 'end' }"
              :data-label="stacked && !column.hideLabel ? column.label : undefined"
            >
              <slot :name="`cell-${column.key}`" :row="line.row">{{ value(line.row, column.key) }}</slot>
            </td>
          </tr>
          <tr v-if="opened?.(line.row)" class="ui-table__detail">
            <td :colspan="columns.length"><slot name="detail" :row="line.row" /></td>
          </tr>
        </template>
      </tbody>
    </table>
    <div v-if="$slots.footer" class="ui-table__footer"><slot name="footer" /></div>
  </div>
  <UiButton v-if="more" class="ui-table__more" variant="ghost" size="sm" :loading="busy" @click="emit('more')">
    {{ moreLabel ?? t("kit.showMore") }}
  </UiButton>
</template>

<style>
.ui-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.ui-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}

.ui-table th {
  padding: 0 12px 10px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  text-align: left;
  white-space: nowrap;
}

.ui-table td {
  height: 48px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  line-height: 20px;
  vertical-align: middle;
}

.ui-table tbody tr:hover td {
  background: var(--hover);
}

.ui-table .ui-table__end {
  text-align: right;
}

.ui-table__sort {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ui-table__sort:hover {
  color: var(--text);
}

.ui-table__more {
  align-self: flex-start;
  margin-top: 8px;
}

.ui-table__group th {
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--raised);
  color: var(--text);
  font-size: 13px;
  font-weight: 400;
  text-align: left;
}

.ui-table tbody .ui-table__group:hover th {
  background: var(--raised);
}

.ui-table__row--opened td,
.ui-table tbody .ui-table__row--opened:hover td {
  background: var(--hover);
}

.ui-table__detail td {
  height: auto;
  padding: 18px 12px 20px;
  border-top: 1px dashed var(--line);
  background: var(--bg);
}

.ui-table tbody .ui-table__detail:hover td {
  background: var(--bg);
}

.ui-table-wrap--framed {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.ui-table--framed th {
  padding-top: 10px;
}

.ui-table--framed th:first-child,
.ui-table--framed td:first-child {
  padding-left: 20px;
}

.ui-table--framed th:last-child,
.ui-table--framed td:last-child {
  padding-right: 20px;
}

.ui-table--framed .ui-table__group th,
.ui-table--framed .ui-table__detail td {
  padding-right: 20px;
  padding-left: 20px;
}

.ui-table--framed tbody tr:last-child td {
  border-bottom: 0;
}

.ui-table--stacked td {
  padding-block: 12px;
  font-size: 14px;
  line-height: 21px;
  vertical-align: top;
}

@media (width <= 760px) {
  .ui-table--stacked,
  .ui-table--stacked tbody {
    display: block;
  }

  /* Said above each cell instead. */
  .ui-table--stacked thead {
    display: none;
  }

  .ui-table--stacked tr {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 16px 0;
    border-bottom: 1px solid var(--line);
  }

  .ui-table--stacked td {
    height: auto;
    padding: 0;
    border: 0;
  }

  .ui-table--stacked td + td::before {
    display: block;
    color: var(--muted);
    font-size: 12px;
    line-height: 18px;
    content: attr(data-label);
  }

  .ui-table--stacked tbody tr:hover td {
    background: none;
  }
}

.ui-table__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 18px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  color: var(--muted);
}
</style>
