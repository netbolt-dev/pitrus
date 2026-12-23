// In manual mode, what the person entered of the database they protect, kept while they install its server's agent
// first and come back: nothing secret, and in this tab's memory only. The main password is never kept here.
import { ref } from "vue";

import type { ManualDetails } from "../api.js";

export const manualDraft = ref<ManualDetails>();
