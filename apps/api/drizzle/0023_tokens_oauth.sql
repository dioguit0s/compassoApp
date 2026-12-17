ALTER TABLE "api_tokens" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "refresh_hash" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "refresh_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_refresh_hash_idx" ON "api_tokens" USING btree ("refresh_hash");--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_refresh_check" CHECK ("api_tokens"."refresh_hash" is null or ("api_tokens"."kind" = 'service' and "api_tokens"."expires_at" is not null and "api_tokens"."refresh_expires_at" is not null));