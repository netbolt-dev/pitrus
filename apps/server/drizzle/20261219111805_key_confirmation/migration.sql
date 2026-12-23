CREATE TABLE `installation` (
	`id` integer PRIMARY KEY,
	`installation_id` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `account_keys` ADD `confirmed_at` text;--> statement-breakpoint
ALTER TABLE `account_keys` ADD `confirmed_by` text REFERENCES accounts(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `account_keys` ADD `replaced_at` text;