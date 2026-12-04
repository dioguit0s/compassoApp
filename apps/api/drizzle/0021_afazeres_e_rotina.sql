CREATE TABLE "routine_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"date" date NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"server_updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "routine_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "routine_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"time" text,
	"weekdays" integer NOT NULL,
	"notify" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"server_updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "routine_steps_title_check" CHECK (length("routine_steps"."title") > 0),
	CONSTRAINT "routine_steps_time_check" CHECK ("routine_steps"."time" is null or "routine_steps"."time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "routine_steps_weekdays_check" CHECK ("routine_steps"."weekdays" between 1 and 127),
	CONSTRAINT "routine_steps_notify_check" CHECK (not "routine_steps"."notify" or "routine_steps"."time" is not null)
);
--> statement-breakpoint
ALTER TABLE "routine_steps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "todos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"remind_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"server_updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "todos_title_check" CHECK (length("todos"."title") > 0)
);
--> statement-breakpoint
ALTER TABLE "todos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "routine_checks" ADD CONSTRAINT "routine_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_steps_user_id_id_idx" ON "routine_steps" USING btree ("user_id","id");--> statement-breakpoint
ALTER TABLE "routine_checks" ADD CONSTRAINT "routine_checks_step_fk" FOREIGN KEY ("user_id","step_id") REFERENCES "public"."routine_steps"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_steps" ADD CONSTRAINT "routine_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "todos" ADD CONSTRAINT "todos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routine_checks_user_id_server_updated_at_idx" ON "routine_checks" USING btree ("user_id","server_updated_at");--> statement-breakpoint
CREATE INDEX "routine_checks_user_id_step_id_idx" ON "routine_checks" USING btree ("user_id","step_id");--> statement-breakpoint
CREATE INDEX "routine_steps_user_id_server_updated_at_idx" ON "routine_steps" USING btree ("user_id","server_updated_at");--> statement-breakpoint
CREATE INDEX "todos_user_id_server_updated_at_idx" ON "todos" USING btree ("user_id","server_updated_at");--> statement-breakpoint
CREATE POLICY "routine_checks_dono" ON "routine_checks" AS PERMISSIVE FOR ALL TO "compasso_app" USING ("routine_checks"."user_id" = app_user_id()) WITH CHECK ("routine_checks"."user_id" = app_user_id());--> statement-breakpoint
CREATE POLICY "routine_steps_dono" ON "routine_steps" AS PERMISSIVE FOR ALL TO "compasso_app" USING ("routine_steps"."user_id" = app_user_id()) WITH CHECK ("routine_steps"."user_id" = app_user_id());--> statement-breakpoint
CREATE POLICY "todos_dono" ON "todos" AS PERMISSIVE FOR ALL TO "compasso_app" USING ("todos"."user_id" = app_user_id()) WITH CHECK ("todos"."user_id" = app_user_id());