CREATE TABLE `accounts` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`user_handle` text NOT NULL UNIQUE,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`at` text NOT NULL,
	`action` text NOT NULL,
	`account_id` text,
	`account_name` text,
	`ip_address` text,
	`details` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ceremonies` (
	`token_hash` text PRIMARY KEY,
	`kind` text NOT NULL,
	`challenge` text NOT NULL,
	`account_id` text,
	`account_name` text,
	`user_handle` text,
	`invitation_id` text,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `invitations` (
	`id` text PRIMARY KEY,
	`token_hash` text NOT NULL UNIQUE,
	`created_by` text,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	`used_by` text,
	CONSTRAINT `fk_invitations_created_by_accounts_id_fk` FOREIGN KEY (`created_by`) REFERENCES `accounts`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_invitations_used_by_accounts_id_fk` FOREIGN KEY (`used_by`) REFERENCES `accounts`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `passkeys` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`public_key` blob NOT NULL,
	`counter` integer NOT NULL,
	`transports` text NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text,
	CONSTRAINT `fk_passkeys_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `recovery_codes` (
	`code_hash` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`created_at` text NOT NULL,
	`used_at` text,
	CONSTRAINT `fk_recovery_codes_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`method` text NOT NULL,
	`created_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`expires_at` text NOT NULL,
	CONSTRAINT `fk_sessions_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `passkeys_account_id` ON `passkeys` (`account_id`);--> statement-breakpoint
CREATE INDEX `recovery_codes_account_id` ON `recovery_codes` (`account_id`);--> statement-breakpoint
CREATE INDEX `sessions_account_id` ON `sessions` (`account_id`);