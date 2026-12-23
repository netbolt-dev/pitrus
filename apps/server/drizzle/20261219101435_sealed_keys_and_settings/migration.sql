CREATE TABLE `account_key_copies` (
	`account_id` text NOT NULL,
	`protector_id` text NOT NULL,
	`protector` text NOT NULL,
	`passkey_id` text,
	`sealed` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `account_key_copies_pk` PRIMARY KEY(`account_id`, `protector_id`),
	CONSTRAINT `fk_account_key_copies_account_id_account_keys_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account_keys`(`account_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_account_key_copies_passkey_id_passkeys_id_fk` FOREIGN KEY (`passkey_id`) REFERENCES `passkeys`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `account_keys` (
	`account_id` text PRIMARY KEY,
	`public_key` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_account_keys_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `master_key` (
	`id` integer PRIMARY KEY,
	`public_key` text NOT NULL,
	`certification_key` text NOT NULL,
	`kept` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sealed_secrets` (
	`secret` text NOT NULL,
	`account_id` text NOT NULL,
	`sealed` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `sealed_secrets_pk` PRIMARY KEY(`secret`, `account_id`),
	CONSTRAINT `fk_sealed_secrets_account_id_account_keys_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account_keys`(`account_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`name` text PRIMARY KEY,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
