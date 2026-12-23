CREATE TABLE `restored_databases` (
	`id` text PRIMARY KEY,
	`database_id` text NOT NULL,
	`name` text NOT NULL,
	`platform_ref` text,
	`target` text NOT NULL,
	`image` text,
	`state` text NOT NULL,
	`summary` text,
	`keep_until` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_restored_databases_id_procedures_id_fk` FOREIGN KEY (`id`) REFERENCES `procedures`(`id`),
	CONSTRAINT `fk_restored_databases_database_id_protected_databases_id_fk` FOREIGN KEY (`database_id`) REFERENCES `protected_databases`(`id`)
);
--> statement-breakpoint
DROP INDEX `procedures_agent_unfinished`;--> statement-breakpoint
CREATE INDEX `restored_databases_database_id` ON `restored_databases` (`database_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `procedures_agent_unfinished` ON `procedures` (`agent_id`) WHERE state NOT IN ('finished', 'cleaned-up') AND kind NOT IN ('restore', 'discard');