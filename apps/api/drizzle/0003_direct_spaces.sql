CREATE TYPE "public"."group_kind" AS ENUM('group', 'direct');--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "kind" "group_kind" DEFAULT 'group' NOT NULL;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "direct_key" varchar(80);--> statement-breakpoint
CREATE UNIQUE INDEX "groups_direct_key_idx" ON "groups" USING btree ("direct_key");