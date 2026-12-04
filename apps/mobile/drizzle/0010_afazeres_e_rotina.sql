CREATE TABLE `routine_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`step_id` text NOT NULL,
	`date` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`dirty` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `routine_checks_date_step_idx` ON `routine_checks` (`date`,`step_id`);--> statement-breakpoint
CREATE TABLE `routine_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`time` text,
	`weekdays` integer NOT NULL,
	`notify` integer DEFAULT false NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`dirty` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `todos` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`remind_at` integer,
	`done_at` integer,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`dirty` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
-- O cursor volta ao começo: linhas destas tabelas criadas por outro aparelho antes desta
-- atualização já passaram do cursor e nunca mais viriam. O próximo pull traz tudo; é idempotente.
DELETE FROM `metadados` WHERE `chave` = 'cursor';
