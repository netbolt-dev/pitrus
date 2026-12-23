CREATE TABLE `agents` (
	`id` text PRIMARY KEY,
	`resource_name` text NOT NULL,
	`server_ref` text NOT NULL,
	`server_name` text NOT NULL,
	`place_ref` text,
	`verifying_key` text NOT NULL,
	`image` text NOT NULL,
	`heartbeat_url` text,
	`state` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `procedures` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`agent_id` text NOT NULL,
	`database_id` text,
	`input` text NOT NULL,
	`progress` text,
	`state` text NOT NULL,
	`detail` text,
	`answers` text NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_procedures_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`),
	CONSTRAINT `fk_procedures_database_id_protected_databases_id_fk` FOREIGN KEY (`database_id`) REFERENCES `protected_databases`(`id`),
	CONSTRAINT `fk_procedures_created_by_accounts_id_fk` FOREIGN KEY (`created_by`) REFERENCES `accounts`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `protected_databases` (
	`id` text PRIMARY KEY,
	`agent_id` text NOT NULL,
	`platform_ref` text NOT NULL,
	`name` text NOT NULL,
	`engine` text NOT NULL,
	`version` text NOT NULL,
	`host` text NOT NULL,
	`port` integer NOT NULL,
	`replication_user` text NOT NULL,
	`password_generation` integer NOT NULL,
	`state` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_protected_databases_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`)
);
--> statement-breakpoint
CREATE TABLE `sealed_signing_keys` (
	`agent_id` text NOT NULL,
	`account_id` text NOT NULL,
	`sealed` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `sealed_signing_keys_pk` PRIMARY KEY(`agent_id`, `account_id`),
	CONSTRAINT `fk_sealed_signing_keys_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_sealed_signing_keys_account_id_account_keys_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account_keys`(`account_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agents_server_ref` ON `agents` (`server_ref`) WHERE state <> 'retired';--> statement-breakpoint
CREATE UNIQUE INDEX `agents_resource_name` ON `agents` (`resource_name`) WHERE state <> 'retired';--> statement-breakpoint
CREATE UNIQUE INDEX `procedures_agent_unfinished` ON `procedures` (`agent_id`) WHERE state NOT IN ('finished', 'cleaned-up');--> statement-breakpoint
CREATE INDEX `protected_databases_agent_id` ON `protected_databases` (`agent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `protected_databases_platform_ref` ON `protected_databases` (`platform_ref`) WHERE state <> 'abandoned';--> statement-breakpoint
CREATE INDEX `sealed_signing_keys_account_id` ON `sealed_signing_keys` (`account_id`);