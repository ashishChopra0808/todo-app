CREATE TYPE "public"."case_event_type" AS ENUM('note', 'reply_sent', 'requester_message', 'status_changed', 'link_added', 'assigned');--> statement-breakpoint
CREATE TYPE "public"."case_link_target" AS ENUM('report', 'task', 'comment', 'user', 'group', 'file');--> statement-breakpoint
CREATE TYPE "public"."case_source" AS ENUM('in_app', 'web', 'email', 'report', 'other');--> statement-breakpoint
CREATE TYPE "public"."case_status" AS ENUM('new', 'acknowledged', 'in_progress', 'waiting_on_requester', 'resolved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."case_type" AS ENUM('content_complaint', 'intimate_imagery', 'csam', 'account', 'data_access', 'data_correction', 'data_erasure', 'nomination', 'other');--> statement-breakpoint
CREATE TYPE "public"."hold_target" AS ENUM('user', 'deleted_account', 'group', 'task', 'comment', 'file');--> statement-breakpoint
CREATE TYPE "public"."legal_status" AS ENUM('open', 'fulfilled', 'rejected', 'closed');--> statement-breakpoint
CREATE TYPE "public"."report_priority" AS ENUM('urgent', 'normal');--> statement-breakpoint
CREATE TYPE "public"."staff_role" AS ENUM('owner', 'moderator', 'support');--> statement-breakpoint
CREATE TABLE "grievance_case_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid,
	"type" "case_event_type" NOT NULL,
	"body" varchar(4000),
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "grievance_case_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"target_type" "case_link_target" NOT NULL,
	"target_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "grievance_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ref" varchar(20) NOT NULL,
	"source" "case_source" NOT NULL,
	"type" "case_type" NOT NULL,
	"requester_user_id" uuid,
	"requester_contact" text,
	"requester_locale" varchar(10) DEFAULT 'en' NOT NULL,
	"summary" varchar(2000) NOT NULL,
	"status" "case_status" DEFAULT 'new' NOT NULL,
	"priority" "report_priority" DEFAULT 'normal' NOT NULL,
	"assigned_to" uuid,
	"acknowledged_at" timestamp with time zone,
	"ack_due_at" timestamp with time zone NOT NULL,
	"resolve_due_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" varchar(2000),
	"closed_at" timestamp with time zone,
	"purge_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "legal_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"legal_request_id" uuid NOT NULL,
	"target_type" "hold_target" NOT NULL,
	"target_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" uuid
);
--> statement-breakpoint
CREATE TABLE "legal_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ref" varchar(20) NOT NULL,
	"agency" varchar(200) NOT NULL,
	"agency_reference" varchar(200) NOT NULL,
	"legal_basis" varchar(300) NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone,
	"scope" jsonb NOT NULL,
	"status" "legal_status" DEFAULT 'open' NOT NULL,
	"notes_encrypted" text,
	"created_by" uuid,
	"closed_at" timestamp with time zone,
	"purge_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_roles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"role" "staff_role" NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "staff_two_factor" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"secret_encrypted" text NOT NULL,
	"backup_code_hashes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_step" integer DEFAULT 0 NOT NULL,
	"enabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "restored_by" uuid;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "restored_by" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "priority" "report_priority" DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "case_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "restored_by" uuid;--> statement-breakpoint
ALTER TABLE "grievance_case_events" ADD CONSTRAINT "grievance_case_events_case_id_grievance_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."grievance_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grievance_case_events" ADD CONSTRAINT "grievance_case_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grievance_case_links" ADD CONSTRAINT "grievance_case_links_case_id_grievance_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."grievance_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grievance_case_links" ADD CONSTRAINT "grievance_case_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grievance_cases" ADD CONSTRAINT "grievance_cases_requester_user_id_users_id_fk" FOREIGN KEY ("requester_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grievance_cases" ADD CONSTRAINT "grievance_cases_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_legal_request_id_legal_requests_id_fk" FOREIGN KEY ("legal_request_id") REFERENCES "public"."legal_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_requests" ADD CONSTRAINT "legal_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_roles" ADD CONSTRAINT "staff_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_roles" ADD CONSTRAINT "staff_roles_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_two_factor" ADD CONSTRAINT "staff_two_factor_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "grievance_case_events_case_idx" ON "grievance_case_events" USING btree ("case_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "grievance_case_links_unique" ON "grievance_case_links" USING btree ("case_id","target_type","target_id");--> statement-breakpoint
CREATE INDEX "grievance_case_links_target_idx" ON "grievance_case_links" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "grievance_cases_ref_unique" ON "grievance_cases" USING btree ("ref");--> statement-breakpoint
CREATE INDEX "grievance_cases_status_idx" ON "grievance_cases" USING btree ("status","resolve_due_at");--> statement-breakpoint
CREATE INDEX "grievance_cases_requester_idx" ON "grievance_cases" USING btree ("requester_user_id","created_at");--> statement-breakpoint
CREATE INDEX "grievance_cases_purge_idx" ON "grievance_cases" USING btree ("purge_after");--> statement-breakpoint
CREATE INDEX "legal_holds_target_idx" ON "legal_holds" USING btree ("target_type","target_id") WHERE released_at IS NULL;--> statement-breakpoint
CREATE INDEX "legal_holds_request_idx" ON "legal_holds" USING btree ("legal_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "legal_requests_ref_unique" ON "legal_requests" USING btree ("ref");--> statement-breakpoint
CREATE INDEX "legal_requests_status_idx" ON "legal_requests" USING btree ("status","due_at");--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_restored_by_users_id_fk" FOREIGN KEY ("restored_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_restored_by_users_id_fk" FOREIGN KEY ("restored_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_restored_by_users_id_fk" FOREIGN KEY ("restored_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_owner_idx" ON "reports" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "reports_case_idx" ON "reports" USING btree ("case_id");--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "grievance_case_seq";--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "legal_request_seq";--> statement-breakpoint
UPDATE "reports" SET "priority" = 'urgent' WHERE "reason" IN ('child_safety', 'sexual');--> statement-breakpoint
UPDATE "reports" SET "due_at" = "created_at" + CASE WHEN "priority" = 'urgent' THEN interval '24 hours' ELSE interval '15 days' END WHERE "due_at" IS NULL;--> statement-breakpoint
-- Audit log is append-only. Railway's database user is a superuser, so GRANTs don't bind it;
-- a trigger does. The one allowed change is the actor becoming NULL when an account is deleted.
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.audit_purge', true) = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.actor_user_id IS NULL
     AND NEW.id = OLD.id
     AND NEW.action = OLD.action
     AND NEW.target_type IS NOT DISTINCT FROM OLD.target_type
     AND NEW.target_id IS NOT DISTINCT FROM OLD.target_id
     AND NEW.metadata = OLD.metadata
     AND NEW.ip_hash IS NOT DISTINCT FROM OLD.ip_hash
     AND NEW.user_agent IS NOT DISTINCT FROM OLD.user_agent
     AND NEW.request_id IS NOT DISTINCT FROM OLD.request_id
     AND NEW.created_at = OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();
