import { DEFAULT_BACKUP_SCHEDULE } from "@pitrus/core";

/**
 * The schedule of every agent Pitrus installs, for all its databases: the person sets none in v1. The procedures
 * write it in the agent's settings, and the monitoring compares each database's latest full backup with it.
 */
export const AGENT_SCHEDULE = DEFAULT_BACKUP_SCHEDULE;
