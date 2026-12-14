CREATE TABLE "calendar_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "calendar_subscriptions_name_check" CHECK (length("calendar_subscriptions"."name") between 1 and 100),
	CONSTRAINT "calendar_subscriptions_url_check" CHECK ("calendar_subscriptions"."url" like 'https://%')
);
--> statement-breakpoint
ALTER TABLE "calendar_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "calendar_subscriptions" ADD CONSTRAINT "calendar_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_subscriptions_user_id_idx" ON "calendar_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "calendar_subscriptions_last_attempt_at_idx" ON "calendar_subscriptions" USING btree ("last_attempt_at");--> statement-breakpoint
CREATE POLICY "calendar_subscriptions_dono" ON "calendar_subscriptions" AS PERMISSIVE FOR ALL TO "compasso_app" USING ("calendar_subscriptions"."user_id" = app_user_id()) WITH CHECK ("calendar_subscriptions"."user_id" = app_user_id());