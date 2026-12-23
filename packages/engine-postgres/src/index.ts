// The engine seam for PostgreSQL 15 to 19 (docs/adr/0013-postgresql-engine.md).

export { DEFAULT_COMMIT_MARGIN_MS, PROBE_POSITION_SQL, PROBE_TIME_SQL } from "./capture.js";
export { ENGINE_DISPLAY_NAME, ENGINE_NAME, PostgresEngine, type PostgresEngineOptions } from "./engine.js";
export { comparePositions, parsePosition, positionsContinue, walFileName } from "./positions.js";
export { accessRule, DEFAULT_HBA_PATH, DEFAULT_MAX_SLOT_WAL_KEEP_SIZE, DEFAULT_SLOT } from "./settings.js";
export { CHECK_FILES_FUNCTION, NEUTRALIZE_FUNCTION, REQUIRE_AUTH, SANITIZE_AWK } from "./scripts.js";
export {
  localTools,
  type LocalToolsOptions,
  type PostgresTool,
  type RunningTool,
  type ToolExit,
  type ToolRunner,
} from "./tools.js";
export { SUPPORTED_MAJORS } from "./versions.js";
