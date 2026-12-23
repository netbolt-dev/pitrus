CREATE TABLE `tool_backup_journal` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`at` text NOT NULL,
	`interface_id` text NOT NULL,
	`reason` text NOT NULL,
	`outcome` text NOT NULL,
	`failure` text,
	`backup` text,
	`size` integer
);
--> statement-breakpoint
CREATE INDEX `audit_log_account_id` ON `audit_log` (`account_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_log_action` ON `audit_log` (`action`,`id`);--> statement-breakpoint
CREATE INDEX `tool_backup_journal_at` ON `tool_backup_journal` (`at`);