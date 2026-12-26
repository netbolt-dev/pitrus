CREATE TABLE `passwords` (
	`account_id` text PRIMARY KEY,
	`compared_name` text NOT NULL UNIQUE,
	`salt` text NOT NULL,
	`t` integer NOT NULL,
	`m` integer NOT NULL,
	`p` integer NOT NULL,
	`verifying_key` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_passwords_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `totp_secrets` (
	`account_id` text PRIMARY KEY,
	`secret` text NOT NULL,
	`last_step` integer NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_totp_secrets_account_id_passwords_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `passwords`(`account_id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `ceremonies` ADD `totp_secret` text;--> statement-breakpoint
ALTER TABLE `installation` ADD `name_secret` text;