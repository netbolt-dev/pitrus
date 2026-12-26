// The shapes that screens pass to the components of the kit.
import type { DateValue } from "@internationalized/date";
import type { RouteLocationRaw } from "vue-router";

import type { IconName } from "./icons.js";

/** An option of UiRadioGroup. */
export interface RadioOption<V> {
  value: V;
  label: string;
  hint?: string;
  /** A short word after the label, such as "recommended". */
  note?: string;
  /** In cards: a word at the right that compares the options, such as "Strong"; `err` for the one to avoid. */
  aside?: { readonly text: string; readonly tone?: "err" };
}

/** A page of UiJourney; `note` says a word of it, such as "optional". */
export interface JourneyStep {
  label: string;
  note?: string;
}

/** An option of UiSelect or UiCombobox. */
export interface ChoiceOption {
  value: string;
  label: string;
  /** A detail shown at the right, in a fixed pitch, such as a version or a size. */
  meta?: string;
  /** The language of the label, when it differs from the screen's, as for the names of languages. */
  lang?: string;
}

/** An item of UiMenu. */
export interface MenuAction {
  label: string;
  select: () => void;
  icon?: IconName;
  /** The item opens a confirmation: its label ends with an ellipsis. */
  confirms?: boolean;
  /** A gesture that destroys: it comes last, apart from the others. */
  danger?: boolean;
  /** A sentence under the label, when the choice between gestures needs what each one does. */
  description?: string | undefined;
  shortcut?: string;
  disabled?: boolean;
}

/** An applied filter of UiFilters. */
export interface AppliedFilter {
  key: string;
  /** What the filter is on, such as "Who". */
  label: string;
  /** Its value, such as "Ada, Grace". */
  value: string;
}

/** A column of UiTable. */
export interface TableColumn {
  key: string;
  label: string;
  sortable?: boolean;
  align?: "start" | "end";
  mono?: boolean;
  /** The header is read by assistive technologies only, as for a column of actions. */
  hideLabel?: boolean;
}

export type SortDirection = "ascending" | "descending";

export interface TableSort {
  key: string;
  direction: SortDirection;
}

/** A link of UiTabs or UiBreadcrumbs. */
export interface NavLink {
  label: string;
  to?: RouteLocationRaw;
}

/**
 * `next`: the step a procedure will run first once started, not yet in progress. `waiting`: the step waits for the
 * person. `skipped`: the step had nothing to do, as when what it makes was already there.
 */
export type StepState = "done" | "current" | "next" | "waiting" | "todo" | "failed" | "skipped";

/** A step of UiSteps. */
export interface Step {
  label: string;
  state: StepState;
  /** A line under the label, such as a count or the cause of a failure. */
  detail?: string;
  /** A few words after the label, on its line, such as a duration. */
  note?: string;
  /** Names the slot `step-<key>` of UiSteps, which shows content under the step. */
  key?: string;
}

/** The state of a step of a form in sections (UiSection), drawn as its number or a tick. */
export type SectionStepState = "done" | "current" | "todo";

/** A day of UiDayBar: its tone, the words that say its state, and the short text of its tooltip. */
export interface Day {
  key: string;
  /** "gone" is a day the retention no longer keeps: grey, apart from "none", a day not covered yet. */
  tone: "ok" | "warn" | "err" | "none" | "gone";
  /** What assistive technologies read: the day and its state in words. */
  label: string;
  /** The tooltip: the day and its state in a few words. */
  tip: string;
}

export type Tone = "ok" | "warn" | "err" | "info" | "none";

/**
 * A part of the day of UiDayBand, from `start` to `end`, in minutes from midnight at the hour of this device (0 to
 * 1440), and its tone; or, without `end`, a mark at `start`, such as a backup.
 */
export interface DayPart {
  start: number;
  end?: number;
  tone: "ok" | "err" | "none";
}

/** A command of UiCommandPalette. */
export interface Command {
  id: string;
  label: string;
  group: string;
  meta?: string;
  run: () => void;
}

/** The choice of UiDateRange: a preset by its value, or the days typed. */
export type RangeChoice = { preset: string } | { start: DateValue; end: DateValue };

/** A sentence of UiBulletList: the dot of its group's tone, or its own; the names it lists under it, a few words
 * after it (`note`), and, drawn as rows, its icon and a value at its end. `kind` names it for the tests. */
export interface BulletItem {
  text: string;
  tone?: Tone;
  details?: readonly string[];
  note?: string;
  icon?: IconName;
  aside?: string;
  kind?: string;
}

/** A group of UiBulletList: its short title, and the tone of its dots. */
export interface BulletGroup {
  title?: string;
  tone?: Tone;
  items: BulletItem[];
}

/**
 * A value of UiWheel, or of a column of UiTimeField: a value that cannot be chosen is shown greyed, one marked carries
 * a dot, and `description` is what assistive technologies read after its label, such as why it cannot be chosen.
 */
export interface WheelOption {
  key: string;
  label: string;
  disabled?: boolean;
  marked?: boolean;
  description?: string | undefined;
}

/** An hour or a minute of UiTimeField: its number, and its key, which tells the two passes of a repeated hour apart. */
export interface TimeOption extends WheelOption {
  value: number;
}

/** A range of UiRangeList: what it covers, its duration, and, for a gap, a line that says what is missing. */
export interface RangeItem {
  key: string;
  text: string;
  duration: string;
  tone: "ok" | "gap";
  note?: string;
}

/** A day of UiDayStrip: the short weekday over the number, greyed when it cannot be chosen, a dot when marked. */
export interface StripDay {
  key: string;
  weekday: string;
  day: string;
  /** The day in full words, for assistive technologies. */
  label: string;
  disabled?: boolean;
  marked?: boolean;
}

/** A shortcut of UiDateTimePicker: its words, and how long before now it chooses. */
export interface TimeShortcut {
  label: string;
  /** Milliseconds before now. */
  ago: number;
}

/** A row of UiTapList: its title, a line under it, the state at its right, and its key, given back when touched. */
export interface TapItem {
  key: string;
  title: string;
  detail?: string;
  /** A line in a fixed pitch under the detail, such as a name to recognize. */
  code?: string;
  status?: { tone: Tone; label: string };
}
