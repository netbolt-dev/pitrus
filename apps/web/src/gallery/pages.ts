// The pages of the gallery: one per component of the kit, in the groups of the design canvas. The name of each
// component and the patterns it follows are proper names, the same in every language.
export const GROUPS = ["actions", "choices", "dates", "feedback", "data"] as const;
export type Group = (typeof GROUPS)[number];

export interface GalleryPage {
  id: string;
  group: Group;
  component: string;
  patterns: string[];
}

export const PAGES = [
  {
    id: "button",
    group: "actions",
    component: "UiButton",
    patterns: ["Primer Button", "Geist Button", "WAI-ARIA APG Button"],
  },
  {
    id: "iconButton",
    group: "actions",
    component: "UiIconButton",
    patterns: ["Primer IconButton", "WAI-ARIA APG Button"],
  },
  { id: "textField", group: "actions", component: "UiTextField", patterns: ["GOV.UK Text input", "NN/g"] },
  {
    id: "numberField",
    group: "actions",
    component: "UiNumberField",
    patterns: ["WAI-ARIA APG Spinbutton", "GOV.UK Text input", "React Aria NumberField"],
  },
  { id: "secretField", group: "actions", component: "UiSecretField", patterns: ["GOV.UK Password input"] },
  { id: "criteria", group: "actions", component: "UiCriteria", patterns: ["GOV.UK Password input", "Primer"] },
  { id: "copyValue", group: "actions", component: "UiCopyValue", patterns: ["Primer ClipboardCopy", "Geist Snippet"] },
  {
    id: "codeBlock",
    group: "actions",
    component: "UiCodeBlock",
    patterns: ["Primer ClipboardCopy", "Geist Snippet", "GOV.UK Code"],
  },
  { id: "fileDrop", group: "actions", component: "UiFileDrop", patterns: ["GOV.UK File upload"] },
  { id: "checkbox", group: "actions", component: "UiCheckbox", patterns: ["WAI-ARIA APG Checkbox", "NN/g"] },
  {
    id: "switch",
    group: "actions",
    component: "UiSwitch",
    patterns: ["NN/g Toggle switch", "Primer ToggleSwitch", "WAI-ARIA APG Switch"],
  },
  {
    id: "radioGroup",
    group: "actions",
    component: "UiRadioGroup",
    patterns: ["NN/g", "CXL", "WAI-ARIA APG Radio Group"],
  },
  { id: "segmented", group: "actions", component: "UiSegmented", patterns: ["Primer SegmentedControl", "Apple HIG"] },
  {
    id: "actionBar",
    group: "actions",
    component: "UiActionBar",
    patterns: ["Apple HIG Toolbars", "Material Bottom app bar"],
  },
  { id: "select", group: "choices", component: "UiSelect", patterns: ["WAI-ARIA APG Select-only combobox", "NN/g"] },
  {
    id: "combobox",
    group: "choices",
    component: "UiCombobox",
    patterns: ["WAI-ARIA APG Combobox", "Visa Multiselect", "SAP MultiComboBox"],
  },
  { id: "menu", group: "choices", component: "UiMenu", patterns: ["WAI-ARIA APG Menu Button"] },
  {
    id: "languageMenu",
    group: "choices",
    component: "UiLanguageMenu",
    patterns: ["WAI-ARIA APG Menu Button", "Stripe", "Vercel"],
  },
  { id: "filters", group: "choices", component: "UiFilters", patterns: ["Linear", "Vercel"] },
  {
    id: "commandPalette",
    group: "choices",
    component: "UiCommandPalette",
    patterns: ["cmdk", "Linear", "Vercel", "Raycast"],
  },
  { id: "relativeTime", group: "dates", component: "UiRelativeTime", patterns: ["Vercel", "GitHub relative-time"] },
  {
    id: "dateField",
    group: "dates",
    component: "UiDateField",
    patterns: ["GOV.UK Dates", "NN/g Date input", "WAI-ARIA APG Date Picker Dialog"],
  },
  {
    id: "timeField",
    group: "dates",
    component: "UiTimeField",
    patterns: ["React Aria TimeField", "Ant Design TimePicker"],
  },
  { id: "dateRange", group: "dates", component: "UiDateRange", patterns: ["Datadog", "Amplitude", "Grafana"] },
  { id: "dateTimePicker", group: "dates", component: "UiDateTimePicker", patterns: ["Supabase PITR", "Neon Restore"] },
  {
    id: "calendar",
    group: "dates",
    component: "UiCalendar",
    patterns: ["WAI-ARIA APG Date Picker Dialog", "Supabase PITR"],
  },
  { id: "rangeList", group: "dates", component: "UiRangeList", patterns: ["Supabase PITR", "Neon Restore"] },
  { id: "dayStrip", group: "dates", component: "UiDayStrip", patterns: ["Apple Calendar", "Material Date picker"] },
  { id: "wheel", group: "dates", component: "UiWheel", patterns: ["Apple HIG Pickers", "Material Time picker"] },
  { id: "tooltip", group: "feedback", component: "UiTooltip", patterns: ["NN/g Tooltip", "WAI-ARIA APG Tooltip"] },
  { id: "popover", group: "feedback", component: "UiPopover", patterns: ["WAI-ARIA APG Dialog (non-modal)"] },
  {
    id: "dialog",
    group: "feedback",
    component: "UiDialog",
    patterns: ["WAI-ARIA APG Dialog (Modal)", "NN/g Modal & Nonmodal"],
  },
  {
    id: "confirmDialog",
    group: "feedback",
    component: "UiConfirmDialog",
    patterns: ["GitHub", "Geist Destructive Action Modal", "Primer"],
  },
  { id: "sidePanel", group: "feedback", component: "UiSidePanel", patterns: ["NN/g Nonmodal", "Material Side sheet"] },
  { id: "sheet", group: "feedback", component: "UiSheet", patterns: ["Apple HIG Sheets", "Material Bottom sheet"] },
  { id: "toast", group: "feedback", component: "confirmWithToast", patterns: ["Primer", "Red Hat", "Elastic EUI"] },
  { id: "banner", group: "feedback", component: "UiBanner", patterns: ["Primer Banner", "Geist Note"] },
  { id: "status", group: "feedback", component: "UiStatus", patterns: ["Vercel", "Linear"] },
  { id: "tag", group: "feedback", component: "UiTag", patterns: ["Geist Badge"] },
  { id: "progress", group: "feedback", component: "UiProgress", patterns: ["NN/g Progress indicators"] },
  {
    id: "level",
    group: "feedback",
    component: "UiLevel",
    patterns: ["Apple HIG Level indicators", "Material Password strength"],
  },
  { id: "spinner", group: "feedback", component: "UiSpinner", patterns: ["NN/g Progress indicators"] },
  { id: "skeleton", group: "feedback", component: "UiSkeleton", patterns: ["NN/g Skeleton screens"] },
  {
    id: "emptyState",
    group: "feedback",
    component: "UiEmptyState",
    patterns: ["Primer Blankslate", "Geist Empty State"],
  },
  { id: "pageHeader", group: "data", component: "UiPageHeader", patterns: ["Mercury", "Linear"] },
  { id: "stat", group: "data", component: "UiStat", patterns: ["Mercury"] },
  { id: "properties", group: "data", component: "UiProperties", patterns: ["Linear", "Stripe"] },
  { id: "table", group: "data", component: "UiTable", patterns: ["Linear", "Vercel", "WAI-ARIA APG Table"] },
  { id: "tabs", group: "data", component: "UiTabs", patterns: ["Primer UnderlineNav", "WAI-ARIA APG Tabs"] },
  { id: "breadcrumbs", group: "data", component: "UiBreadcrumbs", patterns: ["WAI-ARIA APG Breadcrumb"] },
  { id: "steps", group: "data", component: "UiSteps", patterns: ["GOV.UK Task list", "Vercel Deployments"] },
  { id: "subjectHeader", group: "data", component: "UiSubjectHeader", patterns: ["Vercel Deployments", "Linear"] },
  { id: "card", group: "data", component: "UiCard", patterns: ["Vercel Deployments", "Linear"] },
  { id: "bulletList", group: "data", component: "UiBulletList", patterns: ["GitHub danger zone", "Stripe"] },
  { id: "journey", group: "data", component: "UiJourney", patterns: ["GOV.UK Step by step", "Stripe onboarding"] },
  { id: "dayBar", group: "data", component: "UiDayBar", patterns: ["Atlassian Statuspage", "GitHub contributions"] },
  {
    id: "dayBand",
    group: "data",
    component: "UiDayBand",
    patterns: ["Atlassian Statuspage", "Grafana state timeline"],
  },
  { id: "qrCode", group: "data", component: "UiQrCode", patterns: ["Geist", "Apple HIG"] },
  { id: "avatar", group: "data", component: "UiAvatar", patterns: ["Linear", "GitHub"] },
  { id: "text", group: "data", component: "UiText", patterns: ["Vue I18n component interpolation"] },
  { id: "tapList", group: "data", component: "UiTapList", patterns: ["Apple HIG Lists", "Material Lists"] },
  {
    id: "navDrawer",
    group: "data",
    component: "UiNavDrawer",
    patterns: ["Apple HIG", "Material Navigation drawer"],
  },
  { id: "section", group: "data", component: "UiSection", patterns: ["Stripe", "Vercel"] },
  { id: "sectionNav", group: "data", component: "UiSectionNav", patterns: ["Stripe", "Primer"] },
  {
    id: "disclosure",
    group: "data",
    component: "UiDisclosure",
    patterns: ["WAI-ARIA APG Disclosure", "GOV.UK Details", "NN/g Progressive disclosure"],
  },
  { id: "kbd", group: "data", component: "UiKbd", patterns: ["Linear", "GitHub"] },
  { id: "themeToggle", group: "data", component: "UiThemeToggle", patterns: ["Vercel", "GitHub"] },
] as const satisfies readonly GalleryPage[];

export type PageId = (typeof PAGES)[number]["id"];
