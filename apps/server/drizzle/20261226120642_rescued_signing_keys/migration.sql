CREATE TABLE `rescued_signing_keys` (
	`agent_id` text PRIMARY KEY,
	`sealed` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_rescued_signing_keys_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE
);
