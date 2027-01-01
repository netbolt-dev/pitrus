CREATE TABLE `database_retention` (
	`agent_id` text NOT NULL,
	`database_id` text NOT NULL,
	`platform_ref` text NOT NULL,
	`keep_days` integer,
	`changed_at` text NOT NULL,
	CONSTRAINT `database_retention_pk` PRIMARY KEY(`agent_id`, `database_id`)
);
--> statement-breakpoint
CREATE INDEX `database_retention_platform_ref` ON `database_retention` (`platform_ref`);