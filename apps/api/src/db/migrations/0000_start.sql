CREATE TABLE `request_counts` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`resets_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `wallets` (
	`address` text PRIMARY KEY NOT NULL,
	`words` text NOT NULL,
	`credential_id` text,
	`public_key_hex` text,
	`notice_key` text NOT NULL,
	`signature` text NOT NULL,
	`opening_paid` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wallets_words_unique` ON `wallets` (`words`);--> statement-breakpoint
CREATE TABLE `whisper_asks` (
	`secret_id` text NOT NULL,
	`buyer` text NOT NULL,
	`status` text NOT NULL,
	`number` integer,
	`check_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`secret_id`, `buyer`),
	FOREIGN KEY (`secret_id`) REFERENCES `whisper_secrets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `whisper_asks_buyer_idx` ON `whisper_asks` (`buyer`);--> statement-breakpoint
CREATE INDEX `whisper_asks_check_idx` ON `whisper_asks` (`status`,`check_at`);--> statement-breakpoint
CREATE TABLE `whisper_pushes` (
	`endpoint` text PRIMARY KEY NOT NULL,
	`wallet` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `whisper_pushes_wallet_idx` ON `whisper_pushes` (`wallet`);--> statement-breakpoint
CREATE TABLE `whisper_secrets` (
	`id` text PRIMARY KEY NOT NULL,
	`contract_id` text NOT NULL,
	`title` text NOT NULL,
	`author` text NOT NULL,
	`price` text NOT NULL,
	`box` text NOT NULL,
	`design` text,
	`seed` integer,
	`sealed` integer DEFAULT false NOT NULL,
	`withdrawn` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `whisper_secrets_wall_idx` ON `whisper_secrets` (`created_at`);--> statement-breakpoint
CREATE INDEX `whisper_secrets_author_idx` ON `whisper_secrets` (`author`);--> statement-breakpoint
CREATE INDEX `whisper_secrets_sealed_idx` ON `whisper_secrets` (`sealed`);