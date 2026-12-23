CREATE TABLE `tool_backup` (
	`id` integer PRIMARY KEY,
	`interface_id` text NOT NULL,
	`signing_key` text NOT NULL,
	`verifying_key` text NOT NULL,
	`certificate` text,
	`last_success_at` text,
	`last_backup` text,
	`covered_audit_id` integer,
	`last_attempt_at` text,
	`failing_since` text,
	`failure` text,
	`alerted_at` text,
	`pruned_at` text,
	`created_at` text NOT NULL
);
